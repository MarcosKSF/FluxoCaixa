const http = require("node:http") as typeof import("node:http");
const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
const cryptoApi = require("node:crypto") as typeof import("node:crypto");
const fs = require("node:fs") as typeof import("node:fs");
const pathApi = require("node:path") as typeof import("node:path");
const root = pathApi.resolve(__dirname, "..");
// Cada perfil possui seu próprio arquivo. Testes em memória não tocam os arquivos locais.
const localFile = process.env.CAIXA_DB || pathApi.join(root, "caixa.sqlite");
type LocalDb = InstanceType<typeof DatabaseSync>;
function openLedger(file: string) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS users(email TEXT PRIMARY KEY,role TEXT,hash TEXT);
CREATE TABLE IF NOT EXISTS ledger(id INTEGER PRIMARY KEY, data TEXT, revision INTEGER);
INSERT OR IGNORE INTO ledger VALUES(1,'{"products":[],"entries":[]}',0);`);
  // A versão inicial usava o salt como identificador. Copiá-lo uma vez mantém
  // os vínculos existentes sem alterar vendas antigas quando a senha mudar.
  if (
    !db
      .prepare(
        "SELECT 1 FROM pragma_table_info('users') WHERE name='account_id'",
      )
      .get()
  ) {
    db.exec(`BEGIN IMMEDIATE;
 ALTER TABLE users ADD COLUMN account_id TEXT;
 UPDATE users SET account_id=substr(hash,1,instr(hash,':')-1);
 CREATE UNIQUE INDEX users_account_id ON users(account_id);
 COMMIT;`);
  }
  return db;
}
const primary = openLedger(localFile);
const secondary = openLedger(
  localFile === ":memory:" ? localFile : localFile + ".perfil2.sqlite",
);
// Os nomes são compartilhados. Os identificadores e os livros permanecem fixos.
primary.exec(
  "CREATE TABLE IF NOT EXISTS profile_names(id INTEGER PRIMARY KEY, first TEXT, second TEXT); INSERT OR IGNORE INTO profile_names VALUES(1,'Perfil 1','Perfil 2')",
);
function profileNames() {
  return primary
    .prepare("SELECT first,second FROM profile_names WHERE id=1")
    .get();
}
const general = "admin@exemplo.com",
  manager = "adminvendas@exemplo.com";
type Account = {
  account_id: string;
  email: string;
  role: "geral" | "adminvendas" | "vendedor";
  hash: string;
};
function user(email: string, profile: LocalDb = primary) {
  const db = email === general ? primary : profile;
  return db.prepare("SELECT * FROM users WHERE email=?").get(email) as
    Account | undefined;
}
function hash(
  password: string,
  salt = cryptoApi.randomBytes(16).toString("hex"),
) {
  return salt + ":" + cryptoApi.scryptSync(password, salt, 64).toString("hex");
}
if (!user(general)) {
  const password =
    process.env.CAIXA_INITIAL_PASSWORD ||
    cryptoApi.randomBytes(15).toString("base64url");
  if (password.length < 10) throw Error("Senha inicial curta.");
  primary
    .prepare("INSERT INTO users(email,role,hash,account_id) VALUES(?,?,?,?)")
    .run(general, "geral", hash(password), cryptoApi.randomUUID());
  if (!process.env.CAIXA_INITIAL_PASSWORD)
    console.log(
      "Guarde sua senha de administrador geral agora. Ela aparece apenas nesta primeira execução.",
      general,
      password,
    );
}
const sessions = new Map<
  string,
  { email: string; expires: number; profile: LocalDb }
>();
const attempts = new Map<string, { until: number; count: number }>();
function revoke(email: string, profile: LocalDb = primary) {
  for (const [token, s] of sessions)
    if (s.email === email && (email === general || s.profile === profile))
      sessions.delete(token);
}
function fail(message: string, status = 400): never {
  throw Object.assign(Error(message), { status });
}
function textField(value: unknown, max = 100) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    fail("Campo inválido.");
  return value.trim();
}
function validDate(date: string) {
  return (
    typeof date === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date
  );
}
function manual(data: Entry): Entry {
  if (!validDate(data.date) || !Number.isSafeInteger(data.value) || !data.value)
    fail("Data ou valor inválido.");
  return {
    date: data.date,
    description: textField(data.description),
    category: textField(data.category),
    value: data.value,
    id: cryptoApi.randomUUID(),
  };
}
function managerEmail(db: LocalDb) {
  const row = db
    .prepare("SELECT email FROM users WHERE role='adminvendas'")
    .get();
  return row ? String(row.email) : null;
}
function vendors(db: LocalDb) {
  return db
    .prepare("SELECT email FROM users WHERE role='vendedor' ORDER BY email")
    .all();
}
function ledger(db: LocalDb) {
  return db.prepare("SELECT * FROM ledger WHERE id=1").get() as {
    data: string;
    revision: number;
  };
}
type Payload = {
  first?: string;
  second?: string;
  originalProduct?: Product;
  product?: Product;
  items: OrderItem[];
  orderId: string;
  paymentMethod: PaymentMethod;
  customer?: string;
  email: string;
  password: string;
  name: string;
  customerName: string;
  price: number;
  quantity: number;
  id: string;
  entry: Entry;
  original?: Entry;
  bill: Bill;
  balance: number;
  newPassword?: string;
  revision: number;
};
function localDay() {
  return new Date().toLocaleDateString("sv-SE", {
    timeZone: "America/Sao_Paulo",
  });
}

// A transação começa antes da leitura para serializar vendas e baixas concorrentes.
function change(action: string, b: Payload, account: Account, db: LocalDb) {
  const isGeneral = account.role === "geral";
  let next: Ledger | undefined;
  db.exec("BEGIN IMMEDIATE");
  try {
    const current = ledger(db);
    const state: Ledger = JSON.parse(current.data);
    const bills = state.bills ?? [];
    function balance(id: string, except?: string) {
      const bill = bills.find((x) => x.id === id);
      if (!bill) fail("Despesa indisponível.");
      return billBalance(bill, state.entries, except);
    }
    if (action === "bill" && isGeneral) {
      const draft = b.bill;
      if (
        !draft ||
        !Number.isSafeInteger(draft.amount) ||
        draft.amount <= 0 ||
        draft.amount > 99999999900
      )
        fail("Valor da despesa inválido.");
      const due = draft.due ?? "";
      if (due !== "" && !validDate(due)) fail("Vencimento inválido.");
      const id = b.id || cryptoApi.randomUUID();
      if (b.id) {
        const original = bills.find((x) => x.id === id);
        if (!original || b.revision !== current.revision)
          fail("Reabra a despesa para atualizar os dados.");
        if (draft.amount < original.amount - balance(id))
          fail("O total não pode ser menor que o valor já pago.");
      }
      const date =
        draft.date ?? bills.find((x) => x.id === id)?.date ?? localDay();
      if (!validDate(date)) fail("Data de lançamento inválida.");
      const bill = {
        id,
        date,
        due,
        amount: draft.amount,
        description: textField(draft.description, 80),
        category: textField(draft.category),
      };
      next = {
        ...state,
        bills: [bill, ...bills.filter((x) => x.id !== id)],
        entries: state.entries.map((e) =>
          e.billId === id
            ? { ...e, description: bill.description, category: bill.category }
            : e,
        ),
      };
    } else if (action === "deleteBill" && isGeneral) {
      if (
        !bills.some((x) => x.id === b.id) ||
        state.entries.some((e) => e.billId === b.id)
      )
        fail("Remova os pagamentos vinculados antes de excluir a despesa.");
      next = { ...state, bills: bills.filter((x) => x.id !== b.id) };
    } else if (action === "pay" && isGeneral) {
      const bill = bills.find((x) => x.id === b.id);
      if (!bill || !b.entry || balance(b.id) !== b.balance)
        fail("Saldo alterado. Reabra a despesa.");
      const payment = manual({
        ...b.entry,
        description: bill.description,
        category: bill.category,
      });
      if (payment.value >= 0 || -payment.value > b.balance)
        fail("Pagamento inválido ou superior ao saldo.");
      next = {
        ...state,
        entries: [{ ...payment, billId: bill.id }, ...state.entries],
      };
    } else if (action === "editSale" || action === "deleteSale") {
      if (!isGeneral && account.role !== "adminvendas")
        fail("Acesso negado.", 403);
      const original = state.entries.find((e) => e.id === b.id && e.sale);
      if (!b.id || !original || (original.saleRevision ?? 0) !== b.revision)
        fail("Venda alterada ou excluída. Confira o histórico.");
      next = reverseSale(state, original);
      if (action === "editSale") {
        const ticket =
          original.sale && "orderId" in original.sale
            ? original.sale.orderId
            : cryptoApi.randomUUID().replaceAll("-", "");
        const corrected = checkout(
          next,
          b.items,
          original.date,
          ticket,
          b.paymentMethod,
          b.customer,
          original,
        );
        // A correção mantém a data, o vendedor, o identificador e a ordem no histórico.
        next = {
          ...corrected,
          entries: state.entries.map((e) =>
            e === original
              ? {
                  ...original,
                  ...corrected.entries[0],
                  saleRevision: b.revision + 1,
                }
              : e,
          ),
        };
      }
    } else if (action === "sell" || action === "checkout") {
      next =
        action === "checkout"
          ? checkout(
              state,
              b.items,
              localDay(),
              b.orderId,
              b.paymentMethod,
              b.customer,
            )
          : sell(
              state,
              textField(b.name, 60),
              b.quantity,
              localDay(),
              b.customerName,
            );
      next.entries[0].seller = account.email;
      // Um e-mail reutilizado após a revogação não herda as vendas da conta anterior.
      next.entries[0].sellerId = account.account_id;
      next.entries[0].id = cryptoApi.randomUUID();
    } else if (action === "editStock" || action === "deleteStock") {
      if (!isGeneral && account.role !== "adminvendas")
        fail("Acesso negado.", 403);
      const old = b.originalProduct;
      const currentProduct = state.products.find((p) => p.name === old?.name);
      // Evita sobrescrever uma venda ou reposição enquanto o formulário estava aberto.
      if (
        !old ||
        !currentProduct ||
        currentProduct.stock !== old.stock ||
        currentProduct.price !== old.price
      )
        fail("Estoque alterado. Reabra o produto para conferir.");
      if (action === "deleteStock") {
        next = {
          ...state,
          products: state.products.filter((p) => p !== currentProduct),
        };
      } else {
        const draft = b.product;
        if (
          !draft ||
          !Number.isSafeInteger(draft.price) ||
          draft.price <= 0 ||
          !Number.isSafeInteger(draft.stock) ||
          draft.stock < 0 ||
          draft.stock > 1000000000
        )
          fail("Confira o preço e a quantidade.");
        const name = textField(draft.name, 60);
        if (
          state.products.some(
            (p) =>
              p !== currentProduct &&
              p.name.toLowerCase() === name.toLowerCase(),
          )
        )
          fail("Produto já cadastrado.");
        if (
          name !== old.name &&
          state.entries.some((e) =>
            saleItems(e).some((i) => i.product === old.name),
          )
        )
          fail("O nome identifica vendas anteriores.");
        Object.assign(currentProduct, {
          name,
          price: draft.price,
          stock: draft.stock,
        });
        next = state;
      }
    } else if (action === "receive" && account.role !== "vendedor") {
      next = receive(state, textField(b.name, 60), b.price, b.quantity);
    } else if (action === "entry" && isGeneral) {
      next = { ...state, entries: [manual(b.entry), ...state.entries] };
    } else if (action === "edit" && isGeneral) {
      const item = state.entries.find((e) => e.id === b.id && !e.sale);
      if (!b.id || !item) fail("Lançamento indisponível.");
      const old = b.original;
      if (
        !old ||
        old.date !== item.date ||
        old.value !== item.value ||
        old.description !== item.description ||
        old.category !== item.category
      )
        fail("Lançamento alterado. Feche e abra novamente para revisar.");
      const changed = manual(b.entry);
      if (
        item.billId &&
        (changed.value >= 0 ||
          -changed.value > balance(item.billId, b.id) ||
          changed.description !== item.description ||
          changed.category !== item.category)
      )
        fail("Confira o saldo e os dados da despesa.");
      Object.assign(item, changed, { id: b.id });
      next = state;
    } else if (action === "delete" && isGeneral) {
      if (!b.id || !state.entries.some((e) => e.id === b.id && !e.sale))
        fail("Lançamento indisponível.");
      next = { ...state, entries: state.entries.filter((e) => e.id !== b.id) };
    } else if (action === "remove" && account.role === "adminvendas") {
      if (user(b.email, db)?.role !== "vendedor") fail("Vendedor inválido.");
      db.prepare("DELETE FROM users WHERE email=?").run(b.email);
      revoke(b.email, db);
    } else if (
      (action === "password" && isGeneral) ||
      ((action === "create" || action === "resetVendor") &&
        account.role === "adminvendas")
    ) {
      const email =
        action === "password" && b.email === undefined
          ? (managerEmail(db) ?? manager)
          : textField(b.email, 180).toLowerCase();
      // O PIN é texto para manter os zeros iniciais.
      if (typeof b.password !== "string" || !/^[0-9]{4}$/.test(b.password))
        fail("Use exatamente 4 dígitos.");
      if (action === "password") {
        const previous = managerEmail(db);
        if (
          !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ||
          (previous !== email && user(email, db))
        )
          fail("Use um e-mail válido e disponível.");
        // Preserva o identificador usado nas vendas anteriores.
        if (previous && previous !== email) {
          db.prepare("UPDATE users SET email=? WHERE role='adminvendas'").run(
            email,
          );
          revoke(previous, db);
        }
      }
      if (action === "resetVendor" && user(email, db)?.role !== "vendedor")
        fail("Vendedor inválido.");
      if (action === "create") {
        if (vendors(db).length >= 5)
          fail("Limite de cinco vendedores atingido.");
        if (
          !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ||
          email === manager ||
          user(email, db)
        )
          fail("E-mail inválido ou já utilizado.");
      }
      // Apenas uma conta nova recebe outro identificador, mesmo se o e-mail for reutilizado.
      db.prepare(
        `INSERT INTO users(email,role,hash,account_id) VALUES(?,?,?,?)
 ON CONFLICT(email) DO UPDATE SET hash=excluded.hash`,
      ).run(
        email,
        action === "password" ? "adminvendas" : "vendedor",
        hash(b.password),
        cryptoApi.randomUUID(),
      );
      revoke(email, db);
    } else fail("Acesso negado.", 403);
    db.prepare("UPDATE ledger SET data=?,revision=revision+1 WHERE id=1").run(
      next ? JSON.stringify(next) : current.data,
    );
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
const assets: Record<string, string> = {
  "index.html": "text/html",
  "app.js": "text/javascript",
  "style.css": "text/css",
  "logo-colorida.png": "image/png",
  "logo.png": "image/png",
  "ressuscitado.jpg": "image/jpeg",
};
// A senha temporária só autoriza a troca. A senha atual continua válida até a confirmação.
const recovery = new Map<string, number>();
let nextRequest = 0;
async function requestRecovery(address: string) {
  if (!process.env.RESEND_API_KEY)
    fail("Envio de e-mail ainda não configurado.", 503);
  if (address !== general || Date.now() < nextRequest) return;
  nextRequest = Date.now() + 300000;
  for (const [key, end] of recovery)
    if (end <= Date.now()) recovery.delete(key);
  const code = cryptoApi.randomBytes(18).toString("hex");
  const key = cryptoApi.createHash("sha256").update(code).digest("hex");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + process.env.RESEND_API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: process.env.RECOVERY_FROM || "onboarding@resend.dev",
      to: ["maceio@comshalom.org"],
      subject: "Shalom · Recuperação do Admin Geral local",
      text:
        "Senha temporária do sistema local: " +
        code +
        "\nUse no login do Admin Geral em até 15 minutos e defina uma nova senha. Se não pediu, ignore este e-mail.",
    }),
    signal: AbortSignal.timeout(7000),
  });
  if (!response.ok)
    fail("Falha no envio. Tente novamente em cinco minutos.", 503);
  recovery.set(key, Date.now() + 900000);
}
const server = http.createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Content-Type", "application/json");
  try {
    const pathname = (req.url || "/").split("?")[0];
    const file = pathname === "/" ? "index.html" : pathname.slice(1);
    if (req.method === "GET" && Object.hasOwn(assets, file)) {
      res.setHeader("Content-Type", assets[file]);
      res.end(fs.readFileSync(pathApi.join(root, file)));
      return;
    }
    if (
      req.method !== "POST" ||
      !file.startsWith("api/") ||
      req.headers["content-type"] !== "application/json"
    )
      fail("Rota inválida.", 404);
    if (
      req.headers.origin &&
      new URL(req.headers.origin).host !== req.headers.host
    )
      fail("Origem inválida.", 403);
    const second = file.startsWith("api/evento2/");
    const db = second ? secondary : primary;
    const action = file.slice(second ? "api/evento2/".length : "api/".length);
    let raw = "";
    req.setEncoding("utf8");
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 10000) fail("Arquivo muito grande.");
    }
    const b: Payload = JSON.parse(raw);
    if (!b || typeof b !== "object" || Array.isArray(b))
      fail("Dados inválidos.");
    const token =
      req.headers.cookie?.match(/(?:^|; *)caixa=([a-f0-9]+)/)?.[1] || "";
    const session = sessions.get(token);
    if (action === "profiles") {
      res.end(JSON.stringify(profileNames()));
      return;
    }
    if (action === "recover") {
      await requestRecovery(textField(b.email, 180).toLowerCase());
      res.end("{}");
      return;
    }
    if (action === "login") {
      const ip = req.socket.remoteAddress || "";
      const prior = attempts.get(ip);
      const counter =
        prior && prior.until > Date.now()
          ? prior
          : { until: Date.now() + 60000, count: 0 };
      attempts.set(ip, counter);
      if (counter.count >= 15)
        fail("Aguarde um minuto para tentar novamente.", 429);
      const account = user(textField(b.email, 180).toLowerCase(), db);
      if (account?.role === "geral" && typeof b.password === "string") {
        const key = cryptoApi
          .createHash("sha256")
          .update(b.password)
          .digest("hex");
        if ((recovery.get(key) ?? 0) > Date.now()) {
          if (b.newPassword === undefined) {
            res.end(JSON.stringify({ resetRequired: true }));
            return;
          }
          if (
            typeof b.newPassword !== "string" ||
            b.newPassword.trim().length < 12 ||
            Buffer.byteLength(b.newPassword) > 72 ||
            b.newPassword === b.password
          )
            fail(
              "Escolha outra senha com pelo menos 12 caracteres e até 72 bytes.",
            );
          primary
            .prepare("UPDATE users SET hash=? WHERE email=?")
            .run(hash(b.newPassword), general);
          recovery.clear();
          revoke(general);
          account.hash = user(general)!.hash;
          b.password = b.newPassword;
        }
      }
      if (
        !account ||
        typeof b.password !== "string" ||
        b.password.length > 128 ||
        !cryptoApi.timingSafeEqual(
          Buffer.from(account.hash),
          Buffer.from(hash(b.password, account.hash.split(":")[0])),
        )
      ) {
        counter.count++;
        fail("E-mail ou senha incorretos.", 401);
      }
      for (const [key, value] of sessions)
        if (value.expires <= Date.now()) sessions.delete(key);
      const id = cryptoApi.randomBytes(32).toString("hex");
      sessions.delete(token);
      sessions.set(id, {
        profile: db,
        email: account.email,
        expires: Date.now() + 28800000,
      });
      res.setHeader(
        "Set-Cookie",
        "caixa=" + id + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800",
      );
    } else if (action === "logout") {
      sessions.delete(token);
      res.setHeader(
        "Set-Cookie",
        "caixa=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0",
      );
    } else {
      if (!session || session.expires <= Date.now())
        fail("Entre novamente.", 401);
      // Uma conta da equipe só pode usar o perfil em que fez login.
      if (session.email !== general && session.profile !== db)
        fail("Entre novamente.", 401);
      const account = user(session.email, db);
      if (!account) fail("Entre novamente.", 401);
      if (action === "renameProfiles") {
        if (account.role !== "geral") fail("Acesso negado.", 403);
        const names = [b.first, b.second].map((value) =>
          textField(value, 40).replace(/\s+/g, " "),
        );
        if (names[0].toLowerCase() === names[1].toLowerCase())
          fail("Use nomes diferentes.");
        primary
          .prepare("UPDATE profile_names SET first=?,second=? WHERE id=1")
          .run(...names);
        res.end(JSON.stringify(profileNames()));
        return;
      }
      if (action !== "state") change(action, b, account, db);
      const { data, revision } = ledger(db);
      if (
        action !== "state" ||
        b.revision !== revision ||
        b.email !== account.email
      ) {
        const stored: Ledger = JSON.parse(data);
        const state = account.role === "geral" ? cashView(stored) : stored;
        if (account.role !== "geral") {
          delete state.bills;
          state.entries = state.entries.filter(
            (e) =>
              e.sale &&
              (account.role === "adminvendas" ||
                (e.seller === account.email &&
                  e.sellerId === account.account_id)),
          );
        }
        for (const entry of state.entries) delete entry.sellerId;
        res.end(
          JSON.stringify({
            state,
            revision,
            email: account.email,
            role: account.role,
            managerEmail:
              account.role === "geral" ? managerEmail(db) : undefined,
            vendors: account.role === "adminvendas" ? vendors(db) : [],
          }),
        );
        return;
      }
    }
    res.end("{}");
  } catch (err) {
    const error = err as Error & { status?: number };
    res.statusCode = error.status || 400;
    res.end(
      JSON.stringify({
        error:
          error.status ||
          /^(Estoque|Informe|Confira|Use |Selecione|Valor acima)/.test(
            error.message,
          )
            ? error.message
            : "Não foi possível concluir a operação.",
      }),
    );
  }
});
if (require.main === module)
  server.listen(
    Number(process.env.PORT || 3030),
    process.env.HOST || "127.0.0.1",
    () =>
      console.log(
        "Acesse http://" +
          (process.env.HOST || "127.0.0.1") +
          ":" +
          (process.env.PORT || 3030),
      ),
  );
module.exports = server;
