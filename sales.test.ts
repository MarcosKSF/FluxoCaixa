// Cada cenário parte de estados conhecidos para verificar também que a venda não altera o original.
const initial: Ledger = {
  products: [],
  entries: [
    {
      date: "2026-01-01",
      description: "Anterior",
      category: "Outros",
      value: -50,
    },
  ],
};
const stocked = receive(receive(initial, "Café", 1299, 3), "Chá", 500, 1);
const sold = sell(stocked, "Café", 2, "2026-01-02", "  Ana Júlia  ");
function check(ok: boolean, label: string) {
  if (!ok) throw Error(label);
  console.log("OK", label);
}
function rejects(fn: () => unknown, label: string) {
  try {
    fn();
  } catch {
    check(true, label);
    return;
  }
  throw Error(label);
}
check(
  sold.products[0].stock === 1 && sold.products[1].stock === 1,
  "Baixa apenas do produto vendido",
);
check(
  sold.entries.length === 2 &&
    sold.entries[0].value === 2598 &&
    sold.entries[1] === initial.entries[0],
  "Caixa em centavos e histórico",
);
check(receive(sold, " café ", 1299, 4).products[0].stock === 5, "Reposição");
check(
  sell(sold, "Café", 1, "2026-01-03", "  Ana Júlia  ").products[0].stock === 0,
  "Última unidade",
);
for (const n of [2, 0, -1, 0.5, NaN])
  rejects(
    () => sell(sold, "Café", n, "2026-01-03", "  Ana Júlia  "),
    "Venda inválida " + n,
  );
rejects(
  () => sell(sold, "Outro", 1, "", "  Ana Júlia  "),
  "Produto desconhecido",
);
rejects(() => receive(sold, "Café", 100, 2), "Preço divergente");
check(
  stocked.products[0].stock === 3 &&
    sold.products[0].stock === 1 &&
    sold.entries.length === 2,
  "Estados preservados",
);

rejects(() => receive(initial, "Café", 1299, 0), "Reposição sem unidades");
rejects(
  () =>
    sell(
      receive(initial, "Livro", Number.MAX_SAFE_INTEGER, 2),
      "Livro",
      2,
      "2026-01-03",
      "Ana",
    ),
  "Total acima do limite seguro",
);

const period = reportEntries(sold.entries, "2026-01-01", "2026-01-02", 0);
check(
  period.length === 2 && period[0].value === 2598,
  "Período inclusivo e ordem",
);
check(
  reportEntries(period, "", "2026-01-01", -1).length === 1,
  "Somente saídas",
);
check(
  reportEntries(period, "2026-01-03", "", 0).length === 0,
  "Sem lançamentos",
);
check(
  reportEntries(period, "2026-01-02", "2026-01-02", 1).length === 1,
  "Venda no mesmo dia",
);
const csvText = cashCsv(period);
check(
  csvText.startsWith("\uFEFFData;") &&
    csvText.includes(";Venda;25,98\r\n") &&
    csvText.includes(";Manual;-0,50\r\n"),
  "CSV Excel com origem e centavos",
);
const special = cashCsv([{ ...period[1], description: '=Teste;"A"' }]);
check(
  special.includes("'=Teste;") && special.includes('""A""'),
  "Aspas e proteção contra fórmulas",
);

const onlyIncome = reportEntries(period, "", "", 1);
check(
  onlyIncome.length === 1 &&
    onlyIncome[0].value === 2598 &&
    !cashCsv(onlyIncome).includes("Anterior"),
  "CSV respeita o filtro de tipo mesmo sem datas",
);
check(
  reportEntries(period, "2026-01-02", "2026-01-01", 0).length === 0,
  "Período invertido não retorna lançamentos",
);
check(
  cashCsv(period).split("\r\n")[1] ===
    '02/01/2026;Entrada;"Ana Júlia · 2 × Café";"Vendas";Venda;25,98',
  "Linha CSV com data brasileira, acentos e colunas na ordem esperada",
);

// O histórico é persistido separadamente da saída calculada para o caixa.
const rent: Bill = {
  id: "rent",
  date: "2026-01-01",
  description: "Aluguel",
  amount: 100000,
  category: "Operação",
  due: "",
};
const partial: Entry = {
  id: "p1",
  billId: rent.id,
  date: "2026-02-02",
  description: rent.description,
  category: rent.category,
  value: -30000,
};
const ledgerTest: Ledger = { products: [], bills: [rent], entries: [partial] };
const beforeView = JSON.stringify(ledgerTest);
const viewTest = cashView(ledgerTest);
check(
  JSON.stringify(ledgerTest) === beforeView,
  "Consulta preserva o histórico original",
);
check(
  viewTest.entries.length === 1 &&
    viewTest.entries[0].value === -70000 &&
    viewTest.bills?.[0].payments?.[0].id === "p1",
  "Uma saída líquida por despesa",
);
check(
  billBalance(rent, [partial], partial.id) === 100000,
  "Correção desconsidera a baixa anterior",
);
check(
  billBalance(rent, [partial, { ...partial, billId: "outra" }]) === 70000,
  "Saldos independentes entre despesas",
);
const rentReport = reportEntries(
  financeSummary(viewTest).entries,
  "2026-01-01",
  "2026-01-31",
  -1,
);
check(
  cashCsv(rentReport).includes("01/01/2026;Saída;") &&
    cashCsv(rentReport).includes(";Despesa;-1000,00"),
  "CSV preserva a saída original mesmo com baixa em outro mês",
);
check(
  reportEntries(viewTest.entries, "", "", 1).length === 0,
  "Baixa não gera receita",
);
check(
  cashView({ ...ledgerTest, entries: [{ ...partial, value: -100000 }] }).entries
    .length === 0,
  "A API omite o saldo pendente após quitação",
);
check(
  cashView(initial).bills?.length === 0,
  "Compatibilidade com banco sem despesas",
);
check(
  billStatus(rent, 100000, "2026-02-01") === "Pendente",
  "Sem vencimento não fica vencida",
);
const datedRent = { ...rent, due: "2026-01-31" };
check(
  billStatus(datedRent, 70000, "2026-01-31") === "Parcialmente paga",
  "Vence hoje sem atraso",
);
check(
  billStatus(datedRent, 70000, "2026-02-01") === "Vencida",
  "Saldo vencido após vencimento",
);
check(
  billStatus(datedRent, 0, "2026-02-01") === "Paga",
  "Quitação prevalece sobre vencimento",
);
check(
  sell({ ...stocked, bills: [rent] }, "Café", 1, "2026-01-02", "  Ana Júlia  ")
    .bills?.[0].id === rent.id,
  "Venda preserva as despesas",
);

check(
  sold.entries[0].sale?.customerName === "Ana Júlia",
  "Nome salvo sem espaços nas pontas",
);
for (const invalid of ["", "   ", "x".repeat(81)])
  rejects(
    () => sell(stocked, "Café", 1, "2026-01-02", invalid),
    "Nome inválido",
  );
check(
  entryDescription({
    ...sold.entries[0],
    sale: { product: "Café", price: 1299, quantity: 2 },
  }) === "2 × Café",
  "Venda anterior sem nome",
);
check(
  cashCsv(sell(stocked, "Café", 1, "2026-01-02", "=Teste").entries).includes(
    "'=Teste",
  ),
  "Nome seguro no CSV",
);

const cartTest = [
  { product: "Café", quantity: 2, price: 1299 },
  { product: "Chá", quantity: 1, price: 500 },
];
const ticketTest = "a".repeat(32);
const closedTest = checkout(stocked, cartTest, "2026-01-02", ticketTest, "Pix");
check(
  closedTest.entries[0].value === 3098 &&
    closedTest.entries.length === stocked.entries.length + 1,
  "Comanda com uma única receita",
);
check(
  cashCsv([closedTest.entries[0]]).includes("2 × Café · 1 × Chá"),
  "Itens da comanda no CSV",
);
rejects(() => checkout(stocked, [], "", ticketTest, "Pix"), "Comanda vazia");
rejects(
  () => checkout(stocked, [cartTest[0], cartTest[0]], "", ticketTest, "Pix"),
  "Linhas repetidas na API",
);
rejects(
  () =>
    checkout(stocked, [{ ...cartTest[0], price: 1 }], "", ticketTest, "Pix"),
  "Preço divergente na comanda",
);
rejects(
  () =>
    checkout(
      stocked,
      [{ ...cartTest[0], quantity: 1.5 }],
      "",
      ticketTest,
      "Pix",
    ),
  "Quantidade fracionada na comanda",
);
rejects(
  () => checkout(closedTest, cartTest, "", ticketTest, "Pix"),
  "Reenvio da mesma comanda",
);
check(
  stocked.products[0].stock === 3 && stocked.products[1].stock === 1,
  "Comanda não altera estado original",
);

const anonymousSale = checkout(
  stocked,
  cartTest,
  "2026-01-02",
  ticketTest,
  "Pix",
  "   ",
).entries[0].sale;
check(
  !!anonymousSale && !("customer" in anonymousSale),
  "Nome opcional sem espaços em branco",
);
rejects(
  () =>
    checkout(
      stocked,
      cartTest,
      "2026-01-02",
      ticketTest,
      "Pix",
      "A".repeat(81),
    ),
  "Limite do nome do cliente",
);

for (const method of paymentMethods) {
  const sale = checkout(stocked, cartTest, "2026-01-02", ticketTest, method)
    .entries[0].sale;
  check(
    !!sale && "paymentMethod" in sale && sale.paymentMethod === method,
    "Pagamento por " + method,
  );
}
for (const paid of [0, 30000, 100000, 25000, 0]) {
  const summary = financeSummary(
    cashView({
      ...ledgerTest,
      entries: [
        { ...initial.entries[0], value: 200000 },
        { ...initial.entries[0], value: -5000 },
        ...(paid ? [{ ...partial, value: -paid }] : []),
      ],
    }),
  );
  check(
    summary.income === 200000 &&
      summary.expenses === 105000 &&
      summary.balance === 95000 + paid &&
      summary.settled === paid &&
      summary.entries.length === 3 &&
      summary.entries.filter((e) => e.billId === rent.id)[0].value === -100000,
    "Baixa de " + paid + " centavos altera somente o saldo total",
  );
}

// O polling devolve novas instâncias de objetos mesmo quando a venda não mudou.
const oldOrder = { ...closedTest.entries[0], id: "order-1" };
const refreshed: Ledger = JSON.parse(
  JSON.stringify({ ...closedTest, entries: [oldOrder] }),
);
const editable = saleCatalog(refreshed, oldOrder);
check(
  editable?.[0].stock === stocked.products[0].stock &&
    refreshed.products[0].stock === 1,
  "Atualização automática mantém a edição sem alterar o estoque real",
);
check(
  saleCatalog({ ...refreshed, entries: [] }, oldOrder) === null,
  "Edição bloqueada após exclusão em outra sessão",
);
check(
  saleCatalog(
    { ...refreshed, entries: [{ ...oldOrder, saleRevision: 1 }] },
    oldOrder,
  ) === null,
  "Edição bloqueada após correção em outra sessão",
);
const priced = {
  ...refreshed,
  products: refreshed.products.map((p) => ({ ...p, price: 2000 })),
};
check(
  saleCatalog(priced, oldOrder)?.[0].price === 1299 &&
    saleCatalog(priced)?.[0].price === 2000,
  "Preço histórico só se aplica à edição da venda",
);
const namedOrder = checkout(
  stocked,
  cartTest,
  "2026-01-02",
  ticketTest,
  "Vale",
  " Ana Júlia ",
).entries[0];
check(
  entryDescription(namedOrder) === "Ana Júlia · 2 × Café · 1 × Chá",
  "Cliente e produtos da comanda no caixa",
);
check(
  cashCsv([namedOrder]).includes('"Ana Júlia · 2 × Café · 1 × Chá"'),
  "Nome da comanda no CSV",
);
check(
  cashCsv(
    checkout(stocked, cartTest, "2026-01-02", ticketTest, "Pix", "=Teste")
      .entries,
  ).includes("'=Teste"),
  "Nome da comanda tratado como texto no CSV",
);
check(
  entryDescription(oldOrder) === oldOrder.description,
  "Comanda anônima mantém apenas os produtos",
);
