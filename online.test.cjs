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
