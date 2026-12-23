const { PGlite } = require("@electric-sql/pglite");
const { pgcrypto } = require("@electric-sql/pglite/contrib/pgcrypto");
const db = new PGlite({ extensions: { pgcrypto } });
const assert = require("assert/strict");
async function test() {
  await db.exec(
    "create role anon;create role authenticated;create role service_role;",
  );
  await db.exec(
    require("fs")
      .readFileSync("online.sql", "utf8")
      .replace(/^\uFEFF/, ""),
  );
  await db.exec(
    "insert into shalom.accounts(email,role,password_hash) values('admin@exemplo.com','geral',extensions.crypt('teste-ficticio',extensions.gen_salt('bf',6)))",
  );
  async function api(action, body = {}, id = "a") {
    return (
      await db.query("select public.shalom_api($1,$2,$3,'ip') as data", [
        action,
        JSON.stringify(body),
        id,
      ])
    ).rows[0].data;
  }
  const password = "0007";
  await api("login", {
    email: "admin@exemplo.com",
    password: "teste-ficticio",
  });
  await assert.rejects(api("password", { password: "a123" }));
  await api("password", { password });
  await api("login", { email: "adminvendas@exemplo.com", password }, "b");
  await api("create", { email: "v@teste.com", password }, "b");
  await api("login", { email: "v@teste.com", password }, "c");
  const item = { name: "Teste", price: 200, quantity: 1 };
  assert.equal((await api("receive", item, "c")).status, 403);
  await api("receive", item, "b");
  await assert.rejects(api("sell", item, "c"), /nome do cliente/);
  await assert.rejects(
    api("sell", { ...item, customerName: "   " }, "c"),
    /nome do cliente/,
  );
  await api("sell", { ...item, customerName: "  Ana Júlia " }, "c");
  await assert.rejects(
    api("sell", { ...item, customerName: "José" }, "b"),
    /Estoque/,
  );
  assert.equal((await api("state")).state.entries[0].value, 200);
  const saleEntry = (await api("state")).state.entries[0];
  assert.equal(saleEntry.sale.customerName, "Ana Júlia");
  await api("entry", {
    entry: {
      description: "Inicial",
      category: "Outros",
      date: "2026-01-01",
      value: 100,
    },
  });
  const original = (await api("state")).state.entries.find((e) => !e.sale);
  const entry = {
    description: "Corrigido",
    category: "Vendas",
    date: "2026-02-01",
    value: -1234,
  };
  const edit = { id: original.id, original, entry };
  const blocked = { id: saleEntry.id, original: saleEntry, entry };
  assert.equal((await api("edit", edit, "b")).status, 403);
  await assert.rejects(api("edit", blocked));
  await api("edit", edit);
  await assert.rejects(api("edit", edit));
  const updated = (await api("state")).state.entries;
  assert.equal(updated.length, 2);
  assert.deepEqual(
    updated.find((e) => e.id === original.id),
    { ...entry, id: original.id },
  );
  assert.deepEqual(
    updated.find((e) => e.sale),
    saleEntry,
  );
  // Instalação sobre uma base com contas, venda e lançamento manual.
  const snapshot = async () =>
    (
      await db.query(
        "select (select jsonb_agg(a) from shalom.accounts a) as users,(select jsonb_agg(e) from shalom.entries e) as entries,(select revision from shalom.version) as rev",
      )
    ).rows;
  const before = await snapshot();
  await db.exec(require("fs").readFileSync("expenses.sql", "utf8"));
  assert.deepEqual(await snapshot(), before);
  const expenses = async (action, data = {}, sid = "a") =>
    (
      await db.query("select public.shalom_expenses($1,$2,$3,'ip') as data", [
        action,
        JSON.stringify(data),
        sid,
      ])
    ).rows[0].data;
  const bill = {
    description: "Aluguel",
    category: "Operação",
    date: "2026-01-01",
    due: "",
    amount: 100000,
  };
  assert.equal((await expenses("bill", { bill }, "b")).status, 403);
  assert.equal((await expenses("bill", { bill }, "invalid")).status, 401);
  const start = await expenses("bill", { bill });
  const id = start.state.bills[0].id;
  const values = (v) =>
    v.state.entries.filter((e) => e.billId === id).map((e) => e.value);
  assert.deepEqual(values(start), [-100000]);
  assert.equal((await expenses("state", {}, "b")).state.bills, undefined);
  const pay = {
    id,
    balance: 100000,
    entry: { date: "2026-01-05", value: -30000 },
  };
  const part = await expenses("pay", pay);
  assert.deepEqual(values(part), [-70000]);
  await assert.rejects(expenses("pay", pay));
  await assert.rejects(expenses("deleteBill", { id }));
  const p = part.state.bills[0].payments[0];
  const mod = { id: p.id, original: p, entry: { ...p, value: -25000 } };
  const corrected = await expenses("edit", mod);
  assert.deepEqual(values(corrected), [-75000]);
  await assert.rejects(expenses("edit", mod));
  const full = await expenses("pay", {
    ...pay,
    balance: 75000,
    entry: { ...pay.entry, value: -75000 },
  });
  assert.deepEqual(values(full), []);
  for (const payment of full.state.bills[0].payments)
    await expenses("delete", { id: payment.id });
  const edited = await expenses("bill", {
    id,
    bill: { ...bill, amount: 5000, due: "2026-02-15" },
    revision: (await expenses("state")).revision,
  });
  assert.deepEqual(values(edited), [-5000]);
  assert.deepEqual(
    (await expenses("deleteBill", { id })).state.entries,
    updated,
  );
  assert.deepEqual((await snapshot())[0].users, before[0].users);
  console.log(
    "OK instalação sem alteração de dados e ciclo de despesas no PostgreSQL",
  );
  await api("resetVendor", { email: "v@teste.com", password: "0070" }, "b");
  assert.equal((await api("state", {}, "c")).status, 401);
  await api("login", { email: "v@teste.com", password: "0070" }, "c");
  assert.equal((await api("state", {}, "c")).state.entries.length, 1);
  await api("remove", { email: "v@teste.com" }, "b");
  assert.equal((await api("state", {}, "c")).status, 401);
  await db.exec(require("fs").readFileSync("checkout.sql", "utf8"));
  const checkout = async (order, sid = "b") =>
    (
      await db.query("select public.shalom_checkout($1,$2,'ip') as data", [
        JSON.stringify(order),
        sid,
      ])
    ).rows[0].data;
  const order = {
    paymentMethod: "Pix",
    customer: "  João da Silva  ",
    orderId: "2".repeat(32),
    items: [
      { product: "Suco", quantity: 2, price: 500 },
      { product: "Pão", quantity: 2, price: 250 },
    ],
  };
  for (const i of order.items)
    await api("receive", { name: i.product, quantity: 4, price: i.price }, "b");
  const priorOrder = await expenses("state");
  for (const paymentMethod of [undefined, "", "Outro"])
    await assert.rejects(checkout({ ...order, paymentMethod }));
  assert.equal((await checkout(order, "invalid")).status, 401);
  await assert.rejects(
    checkout({
      ...order,
      items: [order.items[0], { ...order.items[1], quantity: 5 }],
    }),
  );
  await assert.rejects(
    checkout({ ...order, items: [order.items[0], order.items[0]] }),
  );
  assert.deepEqual(await expenses("state"), priorOrder);
  const completed = await checkout(order);
  assert.equal(completed.state.entries[0].value, 1500);
  assert.deepEqual(completed.state.entries[0].sale.items, order.items);
  assert.equal(completed.state.entries[0].sale.customer, "João da Silva");
  assert.equal(completed.state.entries[0].sale.paymentMethod, "Pix");
  assert.equal(
    completed.state.products.find((p) => p.name === "Suco").stock,
    2,
  );
  await assert.rejects(checkout(order));
  assert.equal(
    (await expenses("state")).state.entries.length,
    priorOrder.state.entries.length + 1,
  );
  console.log("OK comanda PostgreSQL, reversão e duplicidade");
  const worker = require("./build/worker.js").default;
  const email = "admin@exemplo.com";
  // Simula o transporte HTTP sem usar credenciais ou enviar mensagens.
  const delivered = [];
  global.fetch = async (url, opts) => {
    const b = JSON.parse(opts.body);
    if (url === "https://api.resend.com/emails") {
      assert.deepEqual(b.to, ["maceio@comshalom.org"]);
      delivered.push(b.text.match(/[a-f0-9]{64}/)[0]);
      return Response.json({});
    }
    if (String(url).endsWith("/rpc/shalom_checkout")) {
      assert.equal(b.action, undefined);
      return Response.json(await checkout(b.body, b.session_key));
    }
    assert.ok(String(url).endsWith("/rpc/shalom_expenses"));
    return Response.json(await expenses(b.action, b.body, b.session_key));
  };
  async function web(action, data) {
    const response = await worker.fetch(
      new Request("https://test.local/api/" + action, {
        method: "POST",
        headers: {
          origin: "https://test.local",
          "content-type": "application/json",
        },
        body: JSON.stringify(data),
      }),
      { SUPABASE_KEY: "mock", RESEND_API_KEY: "mock" },
    );
    assert.equal(response.status, 200);
    return response.json();
  }
  const session = "a".repeat(64);
  await api("login", { email: "adminvendas@exemplo.com", password }, session);
  const response = await worker.fetch(
    new Request("https://test.local/api/checkout", {
      method: "POST",
      headers: {
        origin: "https://test.local",
        "content-type": "application/json",
        cookie: "__Host-caixa=" + session,
      },
      body: JSON.stringify({ ...order, orderId: "3".repeat(32) }),
    }),
    { SUPABASE_KEY: "mock", SUPABASE_URL: "https://test.local" },
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).state.entries[0].value, 1500);
  await api("create", { email: "sales@teste.com", password }, "b");
  await api("login", { email: "sales@teste.com", password }, "sales");
  const target = completed.state.entries[0];
  const correction = {
    ...order,
    id: target.id,
    revision: 0,
    operation: "editSale",
    items: [{ ...order.items[1], quantity: 1 }],
    customer: "Ana",
    paymentMethod: "Vale",
  };
  for (const operation of ["editSale", "deleteSale"])
    assert.equal(
      (await checkout({ ...correction, operation }, "sales")).status,
      403,
    );
  const beforeEdit = await expenses("state");
  await assert.rejects(
    checkout({ ...correction, items: [{ ...order.items[1], quantity: 5 }] }),
  );
  assert.deepEqual(await expenses("state"), beforeEdit);
  const originalProduct = beforeEdit.state.products.find(
    (p) => p.name === "Pão",
  );
  const stockEdit = {
    operation: "editStock",
    originalProduct,
    product: { ...originalProduct, price: 320 },
  };
  for (const operation of ["editStock", "deleteStock"])
    assert.equal(
      (await checkout({ ...stockEdit, operation }, "sales")).status,
      403,
    );
  await assert.rejects(
    checkout({ ...stockEdit, product: { ...stockEdit.product, name: "Novo" } }),
  );
  await checkout(stockEdit, "a");
  await assert.rejects(checkout(stockEdit, "b"));
  const revised = await checkout(correction, "b");
  const changedSale = revised.state.entries.find((e) => e.id === target.id);
  assert.equal(changedSale.value, 250);
  assert.equal(changedSale.sale.customer, "Ana");
  assert.equal(changedSale.seller, target.seller);
  assert.equal(changedSale.date, target.date);
  await assert.rejects(
    checkout({ ...correction, operation: "deleteSale" }, "a"),
  );
  const deleted = await checkout(
    { id: target.id, revision: 1, operation: "deleteSale" },
    "a",
  );
  assert.ok(!deleted.state.entries.some((e) => e.id === target.id));
  assert.equal(deleted.state.products.find((p) => p.name === "Suco").stock, 2);
  assert.equal(deleted.state.products.find((p) => p.name === "Pão").stock, 2);
  assert.equal(deleted.state.products.find((p) => p.name === "Pão").price, 320);
  const temp = await api(
    "receive",
    { name: "Teste edição", quantity: 2, price: 100 },
    "b",
  );
  const renamed = { name: "Teste novo", price: 200, stock: 0 };
  const changed = await checkout(
    {
      operation: "editStock",
      originalProduct: temp.state.products.find(
        (p) => p.name === "Teste edição",
      ),
      product: renamed,
    },
    "b",
  );
  assert.deepEqual(
    changed.state.products.find((p) => p.name === renamed.name),
    renamed,
  );
  const removedStock = await checkout(
    { operation: "deleteStock", originalProduct: renamed },
    "a",
  );
  assert.deepEqual(removedStock.state.entries, deleted.state.entries);
  assert.ok(!removedStock.state.products.some((p) => p.name === renamed.name));
  console.log("OK Worker e PostgreSQL: permissões, edição, exclusão e estoque");
  await web("recover", { email: "outro@example.org" });
  assert.equal(delivered.length, 0);
  await web("recover", { email, to: "outro@example.org" });
  await web("recover", { email });
  assert.equal(delivered.length, 1);
  await db.exec(
    "update shalom.recovery set created=now()-interval '16 minutes'",
  );
  assert.equal(
    (await api("login", { email, password: delivered[0] }, "t")).status,
    401,
  );
  await web("recover", { email });
  const temporary = delivered[1];
  assert.equal(
    (await web("login", { email, password: temporary })).resetRequired,
    true,
  );
  await web("login", {
    email,
    password: temporary,
    newPassword: "nova-123456789",
  });
  assert.equal((await api("state", {}, "a")).status, 401);
  assert.equal(
    (await api("login", { email, password: temporary }, "t")).status,
    401,
  );
  await web("login", { email, password: "nova-123456789" });
  await db.exec(require("./evento2.cjs"));
  const second = async (action, body, token) =>
    (
      await db.query("select public.shalom2_expenses($1,$2,$3,'ip') as data", [
        action,
        JSON.stringify(body),
        token,
      ])
    ).rows[0].data;
  const first = await api(
    "login",
    { email, password: "nova-123456789" },
    "first",
  );
  assert.equal(first.status, undefined);
  assert.equal((await second("state", {}, "first")).role, "geral");
  await api("login", { email: "adminvendas@exemplo.com", password }, "limited");
  assert.equal((await api("state", {}, "limited")).role, "adminvendas");
  assert.equal((await second("state", {}, "limited")).status, 401);
  await second("login", { email, password: "nova-123456789" }, "second");
  assert.equal((await api("state", {}, "second")).role, "geral");
  const firstSnapshot = await api("state", {}, "first");
  assert.deepEqual((await second("state", {}, "second")).state.entries, []);
  await second(
    "receive",
    { name: "Exclusivo", price: 300, quantity: 4 },
    "second",
  );
  assert.equal(
    (await second("state", {}, "second")).state.products[0].stock,
    4,
  );
  assert.deepEqual(await api("state", {}, "first"), firstSnapshot);
  await second(
    "password",
    { email: "equipe2@teste.com", password: "5721" },
    "first",
  );
  await second(
    "login",
    { email: "equipe2@teste.com", password: "5721" },
    "team2",
  );
  assert.equal((await second("state", {}, "team2")).role, "adminvendas");
  assert.equal((await api("state", {}, "team2")).status, 401);
  const seller2 = { email: "sub@teste.com", password: "9301" };
  await second("create", seller2, "team2");
  await second("login", seller2, "sub2");
  assert.equal((await second("state", {}, "sub2")).role, "vendedor");
  assert.equal((await api("state", {}, "sub2")).status, 401);
  await assert.rejects(second("password", seller2, "first"), /disponível/);
  await second(
    "password",
    { email: "novo@teste.com", password: "2041" },
    "first",
  );
  assert.equal((await second("state", {}, "team2")).status, 401);
  assert.equal(
    (await second("state", {}, "first")).managerEmail,
    "novo@teste.com",
  );
  await second("logout", {}, "second");
  assert.equal((await api("state", {}, "second")).status, 401);
  assert.equal((await second("state", {}, "second")).status, 401);
  const names = { first: "São João", second: "Natal" };
  assert.equal((await api("renameProfiles", names, "limited")).status, 403);
  await assert.rejects(
    api("renameProfiles", { first: "A", second: "a" }, "first"),
    /diferentes/,
  );
  assert.equal((await second("renameProfiles", names, "sub2")).status, 403);
  await assert.rejects(
    api("renameProfiles", { first: "A".repeat(41), second: "B" }, "first"),
    /40 caracteres/,
  );
  await api("renameProfiles", names, "first");
  assert.deepEqual(await second("profiles", {}, ""), names);
  assert.deepEqual(await api("profiles", {}, ""), names);
  await api(
    "renameProfiles",
    { first: "Perfil 1", second: "Perfil 2" },
    "first",
  );
  if (process.env.TEST_EVENT_BROWSER === "1")
    await require("./event-browser.cjs")(db, worker);
  console.log(
    "OK Eventos independentes: contas, sessões, estoque e lançamentos",
  );
  console.log(
    "OK PostgreSQL e Worker: permissões, venda, recuperação e expiração",
  );
}
const originalFetch = global.fetch;
test()
  .catch((e) => {
    console.error(e.message, e.where);
    process.exitCode = 1;
  })
  .finally(async () => {
    global.fetch = originalFetch;
    await db.close();
  });
