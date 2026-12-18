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
const sold = sell(stocked, "Café", 2, "2026-01-02");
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
  sell(sold, "Café", 1, "2026-01-03").products[0].stock === 0,
  "Última unidade",
);
for (const n of [2, 0, -1, 0.5, NaN])
  rejects(() => sell(sold, "Café", n, "2026-01-03"), "Venda inválida " + n);
rejects(() => sell(sold, "Outro", 1, ""), "Produto desconhecido");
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
    ),
  "Total acima do limite seguro",
);

const period = reportEntries(sold.entries, "2026-01-01", "2026-01-02", 0);
check(period.length === 2 && period[0].value === 2598, "Período inclusivo e ordem");
check(reportEntries(period, "", "2026-01-01", -1).length === 1, "Somente saídas");
check(reportEntries(period, "2026-01-03", "", 0).length === 0, "Sem lançamentos");
check(reportEntries(period, "2026-01-02", "2026-01-02", 1).length === 1, "Venda no mesmo dia");
const csvText = cashCsv(period);
check(csvText.startsWith("\uFEFFData;") && csvText.includes(";Venda;25,98\r\n") &&
  csvText.includes(";Manual;-0,50\r\n"), "CSV Excel com origem e centavos");
const special = cashCsv([{...period[1], description: '=Teste;"A"'}]);
check(special.includes("'=Teste;") && special.includes('""A""'), "Aspas e proteção contra fórmulas");

const onlyIncome = reportEntries(period, "", "", 1);
check(
  onlyIncome.length === 1 && onlyIncome[0].value === 2598 &&
    !cashCsv(onlyIncome).includes("Anterior"),
  "CSV respeita o filtro de tipo mesmo sem datas",
);
check(
  reportEntries(period, "2026-01-02", "2026-01-01", 0).length === 0,
  "Período invertido não retorna lançamentos",
);
check(
  cashCsv(period).split("\r\n")[1] ===
    '02/01/2026;Entrada;"2 × Café";"Vendas";Venda;25,98',
  "Linha CSV com data brasileira, acentos e colunas na ordem esperada",
);
