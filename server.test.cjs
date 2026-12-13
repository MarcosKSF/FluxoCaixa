const assert = require("node:assert/strict");
process.env.CAIXA_DB = ":memory:";
const password = (process.env.CAIXA_INITIAL_PASSWORD = "apenas-teste-123");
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
  await admin("login", { email: "admin@exemplo.com", password });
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
  await admin("import", {
    ledger: {
      products: [],
      entries: [
        {
          date: "2026-01-01",
          value: 100,
          description: "Teste",
          category: "Outros",
        },
      ],
    },
  });
  await admin("import", { ledger: { products: [], entries: [] } }, 400);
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
  await admin("delete", { id: state.entries[0].id }, 400);
  await manager("remove", { email: "1@teste.com" });
  await a("state", {}, 401);
  await manager("create", { email: "6@teste.com", password });
  await admin("password", { password: "senha-alterada-456" });
  await manager("state", {}, 401);
  await manager("login", { email: "adminvendas@exemplo.com", password }, 401);
  await manager("login", {
    email: "adminvendas@exemplo.com",
    password: "senha-alterada-456",
  });
  console.log(
    "OK permissões, limite, importação, concorrência, revogação e senha",
  );
}
server.listen(0, "127.0.0.1", () =>
  test()
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => server.close()),
);
