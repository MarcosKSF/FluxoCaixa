const http = require("node:http") as typeof import("node:http");
const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
const cryptoApi = require("node:crypto") as typeof import("node:crypto");
const fs = require("node:fs") as typeof import("node:fs");
const pathApi = require("node:path") as typeof import("node:path");
const root = pathApi.resolve(__dirname, "..");
const db = new DatabaseSync(
  process.env.CAIXA_DB || pathApi.join(root, "caixa.sqlite"),
);
db.exec(`CREATE TABLE IF NOT EXISTS users(email TEXT PRIMARY KEY,role TEXT,hash TEXT);
CREATE TABLE IF NOT EXISTS ledger(id INTEGER PRIMARY KEY, data TEXT, revision INTEGER);
INSERT OR IGNORE INTO ledger VALUES(1,'{"products":[],"entries":[]}',0);`);
const general = "admin@exemplo.com",
  manager = "adminvendas@exemplo.com";
type Account = {
  email: string;
  role: "geral" | "adminvendas" | "vendedor";
  hash: string;
};
function user(email: string) {
  return db.prepare("SELECT * FROM users WHERE email=?").get(email) as
    | Account
    | undefined;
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
  db.prepare("INSERT INTO users VALUES(?,?,?)").run(
    general,
    "geral",
    hash(password),
  );
  if (!process.env.CAIXA_INITIAL_PASSWORD)
    console.log(
      "Guarde sua senha de administrador geral agora. Ela aparece apenas nesta primeira execução.",
      general,
      password,
    );
}
const sessions = new Map<string, { email: string; expires: number }>();
const attempts = new Map<string, { until: number; count: number }>();
function revoke(email: string) {
  for (const [token, s] of sessions)
    if (s.email === email) sessions.delete(token);
}
function fail(message: string, status = 400): never {
  throw Object.assign(Error(message), { status });
}
function textField(value: unknown, max = 100) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    fail("Campo inválido.");
  return value.trim();
}
function manual(data: Entry): Entry {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(data.date) ||
    !Number.isSafeInteger(data.value) ||
    !data.value
  )
    fail("Data ou valor inválido.");
  return {
    date: data.date,
    description: textField(data.description),
    category: textField(data.category),
    value: data.value,
    id: cryptoApi.randomUUID(),
  };
}
function migrate(old: Ledger): Ledger {
  const products: Product[] = [];
  for (const p of old.products) {
    const name = textField(p.name, 60);
    validateUnits(p.price);
    if (
      !Number.isSafeInteger(p.stock) ||
      p.stock < 0 ||
      products.some((i) => i.name.toLowerCase() === name.toLowerCase())
    )
      fail("Estoque inválido.");
    products.push({ name, price: p.price, stock: p.stock });
  }
  const entries = old.entries.map((e) => {
    const item = manual(e);
    if (e.sale) {
      const { quantity, price, product } = e.sale;
      validateUnits(quantity);
      validateUnits(price);
      if (quantity * price !== item.value) fail("Venda inválida.");
      item.sale = { quantity, price, product: textField(product, 60) };
    }
    return item;
  });
  return { products, entries };
}
function vendors() {
  return db
    .prepare("SELECT email FROM users WHERE role='vendedor' ORDER BY email")
    .all();
}
function ledger() {
  return db.prepare("SELECT * FROM ledger WHERE id=1").get() as {
    data: string;
    revision: number;
  };
}
type Payload = {
  email: string;
  password: string;
  name: string;
  price: number;
  quantity: number;
  id: string;
  entry: Entry;
  ledger: Ledger;
  revision: number;
};
// O bloqueio é adquirido antes da leitura. Duas vendas nunca usam o mesmo saldo inicial.
function change(action: string, b: Payload, account: Account) {
  const isGeneral = account.role === "geral";
  let next: Ledger | undefined;
  db.exec("BEGIN IMMEDIATE");
  try {
    const current = ledger();
    const state: Ledger = JSON.parse(current.data);
    if (action === "sell") {
      next = sell(
        state,
        textField(b.name, 60),
        b.quantity,
        new Date().toLocaleDateString("sv-SE", {
          timeZone: "America/Sao_Paulo",
        }),
      );
      next.entries[0].seller = account.email;
      // Um e-mail reutilizado após a revogação não herda as vendas da conta anterior.
      next.entries[0].sellerId = account.hash.split(":")[0];
      next.entries[0].id = cryptoApi.randomUUID();
    } else if (action === "receive" && account.role !== "vendedor") {
      next = receive(state, textField(b.name, 60), b.price, b.quantity);
    } else if (action === "entry" && isGeneral) {
      next = { ...state, entries: [manual(b.entry), ...state.entries] };
    } else if (action === "delete" && isGeneral) {
      if (!b.id || !state.entries.some((e) => e.id === b.id && !e.sale))
        fail("Lançamento indisponível.");
      next = { ...state, entries: state.entries.filter((e) => e.id !== b.id) };
    } else if (action === "import" && isGeneral) {
      if (current.revision && (state.entries.length || state.products.length))
        fail("O caixa já possui dados.");
      next = migrate(b.ledger);
    } else if (action === "remove" && account.role === "adminvendas") {
      if (user(b.email)?.role !== "vendedor") fail("Vendedor inválido.");
      db.prepare("DELETE FROM users WHERE email=?").run(b.email);
      revoke(b.email);
    } else if (
      (action === "password" && isGeneral) ||
      (action === "create" && account.role === "adminvendas")
    ) {
      const email =
        action === "password" ? manager : textField(b.email, 180).toLowerCase();
      if (
        typeof b.password !== "string" ||
        b.password.trim().length < 10 ||
        b.password.length > 128
      )
        fail("Use uma senha de 10 a 128 caracteres.");
      if (action === "create") {
        if (vendors().length >= 5) fail("Limite de cinco vendedores atingido.");
        if (
          !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ||
          email === manager ||
          user(email)
        )
          fail("E-mail inválido ou já utilizado.");
      }
      db.prepare("INSERT OR REPLACE INTO users VALUES(?,?,?)").run(
        email,
        action === "password" ? "adminvendas" : "vendedor",
        hash(b.password),
      );
      revoke(email);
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
  "logo.jpg": "image/jpeg",
  "logo.png": "image/png",
  "ressuscitado.jpg": "image/jpeg",
};
const server = http.createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Content-Type", "application/json");
  try {
    const file = req.url === "/" ? "index.html" : req.url?.slice(1) || "";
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
    const action = file.slice(4);
    let raw = "";
    req.setEncoding("utf8");
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 4000000) fail("Arquivo muito grande.");
    }
    const b: Payload = JSON.parse(raw);
    const token =
      req.headers.cookie?.match(/(?:^|; *)caixa=([a-f0-9]+)/)?.[1] || "";
    const session = sessions.get(token);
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
      const account = user(textField(b.email, 180).toLowerCase());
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
      const id = cryptoApi.randomBytes(32).toString("hex");
      sessions.delete(token);
      sessions.set(id, {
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
      const account = user(session.email);
      if (!account) fail("Entre novamente.", 401);
      if (action !== "state") change(action, b, account);
      const { data, revision } = ledger();
      if (
        action !== "state" ||
        b.revision !== revision ||
        b.email !== account.email
      ) {
        const state: Ledger = JSON.parse(data);
        if (account.role !== "geral")
          state.entries = state.entries.filter(
            (e) =>
              e.sale &&
              (account.role === "adminvendas" ||
                (e.seller === account.email &&
                  e.sellerId === account.hash.split(":")[0])),
          );
        for (const entry of state.entries) delete entry.sellerId;
        res.end(
          JSON.stringify({
            state,
            revision,
            email: account.email,
            role: account.role,
            vendors: account.role === "adminvendas" ? vendors() : [],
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
