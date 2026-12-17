const assert = require("node:assert/strict");
process.env.CAIXA_DB = ":memory:";
const adminPassword = (process.env.CAIXA_INITIAL_PASSWORD = "apenas-teste-123");
const server = require("./build/server.js");
function client() {
  let cookie = "";
  return async (action, data = {}, status = 200) => {
    const response = await fetch(
      "http://127.0.0.1:" + server.address().port + "/api/" + action,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie },
        body: JSON.stringify(data),
      },
    );
    cookie = response.headers.get("set-cookie")?.split(";")[0] || cookie;
    const result = await response.json();
    if (status !== null) assert.equal(response.status, status, result.error);
    return { ...result, status: response.status };
  };
}
async function test() {
  const admin = client(),
    manager = client(),
    a = client(),
    b = client();
  await admin("state", {}, 401);
  await admin("login", { email: "admin@exemplo.com", password: adminPassword });
  const password = "0007";
  for (const invalid of [1234, "123", "12345", "ab12", " 123"])
    await admin("password", { password: invalid }, 400);
  await admin("password", { password });
  await manager("login", { email: "adminvendas@exemplo.com", password });
  await manager("entry", {}, 403);
  await manager("password", { password }, 403);
  for (let i = 1; i <= 5; i++)
    await manager("create", { email: i + "@teste.com", password });
  await manager("create", { email: "6@teste.com", password }, 400);
  await a("login", { email: "1@teste.com", password });
  await b("login", { email: "2@teste.com", password });
  await a("receive", {}, 403);
  await a("create", {}, 403);
  await admin("import", {}, 403);
  await admin("entry", {
    entry: {
      date: "2026-01-01",
      value: 100,
      description: "Teste",
      category: "Outros",
    },
  });
  await admin(
    "entry",
    {
      entry: {
        date: "2026-02-30",
        value: 100,
        description: "Teste",
        category: "Outros",
      },
    },
    400,
  );
  await manager("receive", { name: "Livro", quantity: 1, price: 990 });
  const sale = { name: "Livro", quantity: 1 };
  const results = await Promise.all([
    a("sell", sale, null),
    b("sell", sale, null),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 400]);
  const { state } = await admin("state");
  assert.equal(state.products[0].stock, 0);
  assert.equal(state.entries.length, 2);
  assert.equal(state.entries[0].value, 990);
  assert.equal((await manager("state")).state.entries.length, 1);
  const saleEntry = (await admin("state")).state.entries[0];
  const original = (await admin("state")).state.entries.find(e => !e.sale);
  const entry = { description: "Corrigido", category: "Vendas", date: "2026-02-01", value: -1234 };
  const edit = { id: original.id, original, entry };
  const blocked = { id: saleEntry.id, original: saleEntry, entry };
  await manager("edit", edit, 403);
  await admin("edit", blocked, 400);
  await admin("edit", edit);
  await admin("edit", edit, 400);
  const updated = (await admin("state")).state.entries;
  assert.equal(updated.length, 2);
  assert.deepEqual(updated.find(e => e.id === original.id), { ...entry, id: original.id });
  assert.deepEqual(updated.find(e => e.sale), saleEntry);
  await admin("delete", { id: state.entries[0].id }, 400);
  await manager("resetVendor", { email: "admin@exemplo.com", password }, 400);
  const beforeReset = (await a("state")).state.entries;
  await manager("resetVendor", { email: "1@teste.com", password: "0042" });
  await a("state", {}, 401);
  await a("login", { email: "1@teste.com", password: "0042" });
  assert.deepEqual((await a("state")).state.entries, beforeReset);
  await manager("remove", { email: "1@teste.com" });
  await a("state", {}, 401);
  // A nova conta com o mesmo e-mail não pode ler o histórico da anterior.
  const originalSeller = state.entries[0].seller;
  if (originalSeller !== "1@teste.com")
    await manager("remove", { email: originalSeller });
  await manager("create", { email: originalSeller, password });
  await a("login", { email: originalSeller, password });
  assert.equal((await a("state")).state.entries.length, 0);
  await manager("remove", { email: originalSeller });
  await manager("create", { email: "6@teste.com", password });
  await admin("password", { password: "0900" });
  await manager("state", {}, 401);
  await manager("login", { email: "adminvendas@exemplo.com", password }, 401);
  await manager("login", {
    email: "adminvendas@exemplo.com",
    password: "0900",
  });
  const email = "admin@exemplo.com";
  const requester = client();
  delete process.env.RESEND_API_KEY;
  await requester("recover", { email }, 503);
  const originalFetch = global.fetch;
  const codes = [];
  global.fetch = async (url, options) => {
    if (url !== "https://api.resend.com/emails")
      return originalFetch(url, options);
    const mail = JSON.parse(options.body);
    assert.deepEqual(mail.to, ["maceio@comshalom.org"]);
    codes.push(mail.text.match(/[a-f0-9]{36}/)[0]);
    return Response.json({});
  };
  process.env.RESEND_API_KEY = "simulado";
  await requester("recover", { email: "outra@teste.com" });
  assert.equal(codes.length, 0);
  await requester("recover", { email });
  await requester("recover", { email });
  assert.equal(codes.length, 1);
  assert.equal(
    (await requester("login", { email, password: codes[0] })).resetRequired,
    true,
  );
  await requester("login", {
    email,
    password: codes[0],
    newPassword: "nova-senha-teste",
  });
  await admin("state", {}, 401);
  await requester("login", { email, password: codes[0] }, 401);
  await requester("login", { email, password: "nova-senha-teste" });
  global.fetch = originalFetch;
  console.log("OK recuperação");
  console.log("OK permissões, limite, caixa, concorrência, revogação e senha");
}
server.listen(0, "127.0.0.1", () =>
  test()
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => server.close()),
);
