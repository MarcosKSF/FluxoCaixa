// Cada processo abre os mesmos bancos temporários, sem reutilizar sessões em memória.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const names = { first: "São João", second: "Natal" };

async function exercise(server, seed) {
  let cookie = "";
  async function request(action, body = {}, status = 200) {
    const response = await fetch(
      "http://127.0.0.1:" + server.address().port + "/api/" + action,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie },
        body: JSON.stringify(body),
      },
    );
    assert.equal(response.status, status);
    cookie = response.headers.get("set-cookie")?.split(";")[0] || cookie;
    return response.json();
  }
  await request("evento2/state", {}, 401);
  await request("login", {
    email: "admin@exemplo.com",
    password: process.env.CAIXA_INITIAL_PASSWORD,
  });
  if (seed) {
    await request("evento2/receive", { name: "Café", price: 200, quantity: 3 });
    await request("renameProfiles", names);
  }
  assert.deepEqual(await request("profiles"), names);
  assert.equal((await request("state")).state.products.length, 0);
  assert.equal((await request("evento2/state")).state.products[0].stock, 3);
}

if (process.argv[2] && process.env.PROFILE_TEST_DIR) {
  process.env.CAIXA_DB = path.join(process.env.PROFILE_TEST_DIR, "test.sqlite");
  process.env.CAIXA_INITIAL_PASSWORD = "teste-persistencia";
  const server = require("./build/server.js");
  server.listen(0, "127.0.0.1", () =>
    exercise(server, process.argv[2] === "seed")
      .catch((error) => {
        console.error(error);
        process.exitCode = 1;
      })
      .finally(() => server.close()),
  );
} else {
  const dir = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "fluxo-perfis-"),
  );
  try {
    for (const step of ["seed", "reopen"])
      execFileSync(process.execPath, [__filename, step], {
        env: { ...process.env, PROFILE_TEST_DIR: dir },
        stdio: "inherit",
        timeout: 20000,
      });
    console.log("OK SQLite: nomes e estoque isolado após reiniciar");
  } finally {
    for (const file of ["test.sqlite", "test.sqlite.perfil2.sqlite"])
      fs.rmSync(path.join(dir, file), { force: true });
    fs.rmdirSync(dir);
  }
}
