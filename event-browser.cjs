// Teste opcional com Edge e playwright-core. Todas as requisições ficam locais.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
module.exports = async (db, worker) => {
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    const context = await browser.newContext();
    context.setDefaultTimeout(5000);
    global.fetch = async (url, opts) => {
      const rpc = url.split("/").pop();
      assert.match(rpc, /^shalom2?_expenses$/);
      const { action, body, session_key } = JSON.parse(opts.body);
      const result = await db.query(
        "select public." + rpc + "($1,$2,$3,'browser') as data",
        [action, JSON.stringify(body), session_key],
      );
      return Response.json(result.rows[0].data);
    };
    await context.route("**/*", async (route) => {
      const req = route.request();
      const { pathname, origin } = new URL(req.url());
      if (origin !== "https://test.local") return route.abort();
      if (!pathname.startsWith("/api/")) {
        if (pathname === "/favicon.ico") return route.abort();
        return route.fulfill({
          path: "build/online" + (pathname === "/" ? "/index.html" : pathname),
        });
      }
      const response = await worker.fetch(
        new Request(req.url(), {
          method: req.method(),
          headers: await req.allHeaders(),
          body: req.postData(),
        }),
        { SUPABASE_URL: origin, SUPABASE_KEY: "mock" },
      );
      return route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.text(),
      });
    });
    const a = await context.newPage();
    await a.goto("https://test.local/");
    await a.fill("#access [name=email]", "admin@exemplo.com");
    await a.fill("#access [name=password]", "nova-123456789");
    await a.click("#access button");
    for (const number of [2, 1, 2]) {
      await a.getByRole("button", { name: "Perfil " + number }).click();
      await a.waitForSelector(
        ".eventBar button:nth-child(" + number + ')[aria-pressed="true"]',
      );
    }
    // Renomear a partir do segundo perfil deve atualizar também o login principal.
    await a.click("#accounts");
    await a.fill("#profileNames [name=first]", "São João");
    await a.fill("#profileNames [name=second]", "Natal");
    await a.click("#profileNames button");
    await a.getByRole("button", { name: "Natal", exact: true }).waitFor();
    await a.click("#logout");
    await a.waitForSelector("#access");
    await a.goto("https://test.local/");
    await a.waitForSelector("#access");
    await a.waitForFunction(
      () =>
        document.querySelector("#eventAccess").options[0].textContent ===
        "São João",
    );
    assert.equal((await context.cookies()).length, 0);
    console.log("OK Edge: um login, troca de perfis e saída comum");
  } finally {
    await browser.close();
  }
};
