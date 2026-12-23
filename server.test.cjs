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
  // Mesmo login geral, mas equipe, estoque e revisão independentes.
  const names = { first: "Festa São João", second: "Encontro de Natal" };
  await client()("renameProfiles", names, 401);
  await manager("renameProfiles", names, 403);
  await admin("renameProfiles", { first: "A".repeat(41), second: "B" }, 400);
  await admin("renameProfiles", { first: " ", second: "Teste" }, 400);
  await admin("renameProfiles", { first: "A", second: "a" }, 400);
  await admin("evento2/renameProfiles", names);
  assert.deepEqual(await client()("profiles"), { ...names, status: 200 });
  const firstProfile = await admin("state");
  await manager("evento2/state", {}, 401);
  await admin("evento2/password", {
    email: "equipe2@teste.com",
    password: "9321",
  });
  const other = client();
  await other("evento2/login", {
    email: "equipe2@teste.com",
    password: "9321",
  });
  await other("state", {}, 401);
  const seller2 = client();
  const credentials = { email: "vendedor2@teste.com", password: "4821" };
  await other("evento2/create", credentials);
  await seller2("login", credentials, 401);
  await seller2("evento2/login", credentials);
  await seller2("state", {}, 401);
  await seller2("evento2/create", credentials, 403);
  await seller2("evento2/renameProfiles", names, 403);
  assert.deepEqual(await client()("evento2/profiles"), {
    ...names,
    status: 200,
  });
  await admin("evento2/password", credentials, 400);
  await admin("evento2/password", {
    email: "novo2@teste.com",
    password: "5821",
  });
  await other("evento2/state", {}, 401);
  await other("evento2/login", { email: "novo2@teste.com", password: "5821" });
  assert.equal(
    (await other("evento2/state")).vendors[0].email,
    credentials.email,
  );
  assert.equal((await seller2("evento2/state")).role, "vendedor");
  await other("evento2/receive", { name: "Teste 2", price: 500, quantity: 3 });
  assert.equal((await admin("evento2/state")).state.products[0].stock, 3);
  assert.deepEqual(await admin("state"), firstProfile);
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
  const bill = { description: "Aluguel", category: "Operação", amount: 100000 };
  await manager("bill", { bill }, 403);
  await admin("bill", { bill: { ...bill, due: "2026-02-30" } }, 400);
  await admin("bill", { bill: { ...bill, date: "2026-02-30" } }, 400);
  await admin("bill", { bill: { ...bill, amount: 0 } }, 400);
  const created = await admin("bill", { bill });
  const id = created.state.bills[0].id;
  assert.equal(created.state.bills[0].due, "");
  assert.equal(created.state.entries.length, 2);
  const expense = (view) =>
    view.state.entries.filter((e) => e.billId === id).map((e) => e.value);
  assert.deepEqual(expense(created), [-100000]);
  assert.equal((await manager("state")).state.bills, undefined);
  const pay = {
    id,
    balance: 100000,
    entry: { value: -30000, date: "2026-01-01" },
  };
  await admin("pay", { ...pay, entry: { ...pay.entry, value: 30000 } }, 400);
  await manager("pay", pay, 403);
  await admin("delete", { id }, 400);
  // Duas requisições com o mesmo saldo inicial não podem confirmar a mesma baixa.
  const attempts = await Promise.all([
    admin("pay", pay, null),
    admin("pay", pay, null),
  ]);
  assert.deepEqual(attempts.map((x) => x.status).sort(), [200, 400]);
  const paid = await admin("state");
  const payment = paid.state.bills[0].payments[0];
  assert.deepEqual(expense(paid), [-70000]);
  assert.equal(payment.billId, id);
  assert.equal(payment.value, -30000);
  assert.equal(paid.state.entries.length, 2);
  await admin("deleteBill", { id }, 400);
  await admin(
    "bill",
    { id, revision: paid.revision, bill: { ...bill, amount: 29999 } },
    400,
  );
  const correction = {
    id: payment.id,
    original: payment,
    entry: { ...payment, value: -20000 },
  };
  await admin(
    "edit",
    { ...correction, entry: { ...payment, value: 100 } },
    400,
  );
  await admin(
    "edit",
    { ...correction, entry: { ...payment, value: -100001 } },
    400,
  );
  await admin("bill", { id, revision: created.revision, bill }, 400);
  const corrected = await admin("edit", correction);
  assert.deepEqual(expense(corrected), [-80000]);
  await admin(
    "pay",
    { ...pay, balance: 80000, entry: { ...pay.entry, value: -80001 } },
    400,
  );
  const settled = await admin("pay", {
    ...pay,
    balance: 80000,
    entry: { ...pay.entry, value: -80000 },
  });
  assert.deepEqual(expense(settled), []);
  assert.equal(settled.state.entries.length, 1);
  await admin("pay", { ...pay, balance: 0 }, 400);
  const renamed = await admin("bill", {
    id,
    revision: settled.revision,
    bill: { ...bill, description: "Sala", due: "2026-01-20" },
  });
  assert.equal(
    renamed.state.bills[0].payments.filter((e) => e.description === "Sala")
      .length,
    2,
  );
  for (const e of renamed.state.bills[0].payments)
    await admin("delete", { id: e.id });
  assert.deepEqual(expense(await admin("state")), [-100000]);
  assert.deepEqual(expense(await admin("deleteBill", { id })), []);
  console.log(
    "OK despesas, pagamentos parciais, edição, quitação, exclusão e concorrência",
  );
  await manager("receive", { name: "Livro", quantity: 1, price: 990 });
  await a("sell", { name: "Livro", quantity: 1 }, 400);
  const sale = { name: "Livro", quantity: 1, customerName: "  João Silva " };
  const results = await Promise.all([
    a("sell", sale, null),
    b("sell", sale, null),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 400]);
  const { state } = await admin("state");
  assert.equal(state.products[0].stock, 0);
  assert.equal(state.entries.length, 2);
  assert.equal(state.entries[0].sale.customerName, "João Silva");
  assert.equal(state.entries[0].value, 990);
  assert.equal((await manager("state")).state.entries.length, 1);
  const saleEntry = (await admin("state")).state.entries[0];
  const original = (await admin("state")).state.entries.find((e) => !e.sale);
  const entry = {
    description: "Corrigido",
    category: "Vendas",
    date: "2026-02-01",
    value: -1234,
  };
  const edit = { id: original.id, original, entry };
  const blocked = { id: saleEntry.id, original: saleEntry, entry };
  await manager("edit", edit, 403);
  await admin("edit", blocked, 400);
  await admin("edit", edit);
  await admin("edit", edit, 400);
  const updated = (await admin("state")).state.entries;
  assert.equal(updated.length, 2);
  assert.deepEqual(
    updated.find((e) => e.id === original.id),
    { ...entry, id: original.id },
  );
  assert.deepEqual(
    updated.find((e) => e.sale),
    saleEntry,
  );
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
  await manager("receive", { name: "Suco", quantity: 4, price: 500 });
  await manager("receive", { name: "Pão", quantity: 2, price: 250 });
  const order = {
    paymentMethod: "Pix",
    customer: "  João da Silva  ",
    orderId: "1".repeat(32),
    items: [
      { product: "Suco", quantity: 2, price: 500 },
      { product: "Pão", quantity: 2, price: 250 },
    ],
  };
  const prior = await admin("state");
  for (const paymentMethod of [undefined, "", "Outro"])
    await manager("checkout", { ...order, paymentMethod }, 400);
  await manager(
    "checkout",
    { ...order, items: [order.items[0], { ...order.items[1], quantity: 3 }] },
    400,
  );
  assert.deepEqual((await admin("state")).state, prior.state);
  const purchases = await Promise.all([
    manager("checkout", order, null),
    manager("checkout", order, null),
  ]);
  assert.deepEqual(purchases.map((x) => x.status).sort(), [200, 400]);
  const afterOrder = await admin("state");
  assert.equal(afterOrder.state.entries.length, prior.state.entries.length + 1);
  assert.equal(afterOrder.state.entries[0].value, 1500);
  assert.deepEqual(afterOrder.state.entries[0].sale.items, order.items);
  assert.equal(afterOrder.state.entries[0].sale.customer, "João da Silva");
  assert.equal(afterOrder.state.entries[0].sale.paymentMethod, "Pix");
  assert.equal(
    afterOrder.state.products.find((p) => p.name === "Suco").stock,
    2,
  );
  assert.equal(
    afterOrder.state.products.find((p) => p.name === "Pão").stock,
    0,
  );
  const vendor = client();
  await vendor("login", { email: "6@teste.com", password });
  const target = afterOrder.state.entries[0];
  const changeSale = {
    ...order,
    id: target.id,
    revision: 0,
    items: [{ ...order.items[0], quantity: 3 }],
    paymentMethod: "Vale",
    customer: "Ana",
  };
  for (const op of ["editSale", "deleteSale"])
    await vendor(op, changeSale, 403);
  await manager(
    "editSale",
    { ...changeSale, items: [{ ...order.items[0], quantity: 5 }] },
    400,
  );
  assert.deepEqual((await admin("state")).state, afterOrder.state);
  const originalProduct = afterOrder.state.products.find(
    (p) => p.name === "Suco",
  );
  const product = { ...originalProduct, price: 700 };
  for (const op of ["editStock", "deleteStock"])
    await vendor(op, { originalProduct, product }, 403);
  await admin(
    "editStock",
    { originalProduct, product: { ...product, name: "Outro" } },
    400,
  );
  const repriced = await manager("editStock", { originalProduct, product });
  assert.deepEqual(repriced.state.entries[0], target);
  await admin("deleteStock", { originalProduct }, 400);
  const fixed = await admin("editSale", changeSale);
  const updatedSale = fixed.state.entries[0];
  assert.equal(updatedSale.seller, target.seller);
  assert.equal(updatedSale.date, target.date);
  assert.equal(updatedSale.id, target.id);
  assert.equal(updatedSale.sale.customer, "Ana");
  assert.equal(updatedSale.sale.paymentMethod, "Vale");
  assert.equal(updatedSale.value, 1500);
  assert.equal(fixed.state.products.find((p) => p.name === "Pão").stock, 2);
  await manager("deleteSale", changeSale, 400);
  const removed = await manager("deleteSale", { id: target.id, revision: 1 });
  const restored = removed.state.products.find((p) => p.name === "Suco");
  assert.deepEqual(restored, { ...product, stock: 4 });
  const renamedProduct = { name: "Suco natural", price: 800, stock: 0 };
  await manager(
    "editStock",
    { originalProduct: restored, product: { ...renamedProduct, stock: -1 } },
    400,
  );
  await admin(
    "editStock",
    { originalProduct: restored, product: { ...renamedProduct, name: "pão" } },
    400,
  );
  await admin("editStock", {
    originalProduct: restored,
    product: renamedProduct,
  });
  const noJuice = await manager("deleteStock", {
    originalProduct: renamedProduct,
  });
  assert.ok(
    !noJuice.state.products.some((p) => p.name === renamedProduct.name),
  );
  console.log(
    "OK estoque local: permissões, saldo absoluto, conflitos e preço histórico",
  );
  assert.deepEqual((await admin("state")).state.entries, prior.state.entries);
  await manager("deleteSale", { id: target.id, revision: 1 }, 400);
  console.log("OK comanda local, permissões, alteração, exclusão e estoque");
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
