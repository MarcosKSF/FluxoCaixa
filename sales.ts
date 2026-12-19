// Valores monetários são inteiros em centavos. O estoque conta unidades indivisíveis.
type Product = { name: string; price: number; stock: number };
type Entry = {
  id?: string;
  billId?: string;
  seller?: string;
  sellerId?: string;
  date: string;
  description: string;
  category: string;
  value: number;
  sale?: {
    customerName?: string;
    product: string;
    quantity: number;
    price: number;
  };
};
type Bill = {
  date?: string;
  payments?: Entry[];
  id: string;
  description: string;
  category: string;
  amount: number;
  due: string;
};
type Ledger = { bills?: Bill[]; products: Product[]; entries: Entry[] };

// As baixas são guardadas em centavos negativos. O saldo em aberto é positivo.
// Ao corrigir uma baixa, retire o valor anterior antes de validar o novo.
function billBalance(bill: Bill, entries: Entry[], except?: string) {
  return (
    bill.amount +
    entries.reduce(
      (sum, e) =>
        e.billId === bill.id && (!except || e.id !== except)
          ? sum + e.value
          : sum,
      0,
    )
  );
}

function billStatus(bill: Bill, remaining: number, day: string) {
  if (!remaining) return "Paga";
  if (bill.due && bill.due < day) return "Vencida";
  return remaining === bill.amount ? "Pendente" : "Parcialmente paga";
}

// Somente para leitura. O caixa e o CSV mostram uma saída pelo saldo atual
// na data do lançamento. Persistir essa saída duplicaria as baixas no próximo cálculo.
function cashView(state: Ledger): Ledger {
  const history = new Map<string, Entry[]>();
  for (const bill of state.bills ?? []) history.set(bill.id, []);
  const entries = state.entries.filter((e) => {
    const payments = e.billId && history.get(e.billId);
    if (!payments) return true;
    payments.push(e);
    return false;
  });
  const bills = (state.bills ?? []).map((bill) => {
    const payments = history.get(bill.id)!;
    // A primeira versão local de 19/12 não registrava a data. O usuário pode corrigi-la.
    const date = bill.date ?? "2026-12-19";
    const remaining = billBalance(bill, payments);
    if (remaining > 0)
      entries.push({
        id: bill.id,
        billId: bill.id,
        date,
        description: bill.description,
        category: bill.category,
        value: -remaining,
      });
    return { ...bill, date, payments };
  });
  return { ...state, bills, entries };
}

function validateUnits(n: number) {
  if (!Number.isSafeInteger(n) || n <= 0)
    throw Error("Informe uma quantidade inteira positiva.");
}

// O nome identifica o produto. Uma reposição mantém o preço já cadastrado.
function receive(
  state: Ledger,
  name: string,
  price: number,
  quantity: number,
): Ledger {
  name = name.trim();
  validateUnits(quantity);
  if (!name || !Number.isSafeInteger(price) || price <= 0)
    throw Error("Confira o produto e o preço.");
  const existing = state.products.find(
    (p) => p.name.toLowerCase() === name.toLowerCase(),
  );
  if (existing && existing.price !== price)
    throw Error("Use o preço cadastrado para repor o estoque.");
  if (existing) validateUnits(existing.stock + quantity);
  const products = existing
    ? state.products.map((p) =>
        p === existing ? { ...p, stock: p.stock + quantity } : p,
      )
    : [...state.products, { name, price, stock: quantity }];
  return { ...state, products };
}

// Devolve um único estado com a baixa e a receita. O chamador decide quando persistir.
function sell(
  state: Ledger,
  name: string,
  quantity: number,
  date: string,
  customerName: string,
): Ledger {
  if (
    typeof customerName !== "string" ||
    !customerName.trim() ||
    customerName.trim().length > 80
  )
    throw Error("Informe o nome do cliente com até 80 caracteres.");
  validateUnits(quantity);
  const product = state.products.find((p) => p.name === name);
  if (!product) throw Error("Selecione um produto.");
  if (quantity > product.stock) throw Error("Estoque insuficiente.");
  const value = quantity * product.price;
  if (!Number.isSafeInteger(value)) throw Error("Valor acima do limite.");
  // O histórico guarda o preço praticado no momento da venda.
  const entry: Entry = {
    date,
    description: quantity + " × " + name,
    category: "Vendas",
    value,
    sale: {
      customerName: customerName.trim(),
      product: name,
      quantity,
      price: product.price,
    },
  };
  return {
    ...state,
    products: state.products.map((p) =>
      p === product ? { ...p, stock: p.stock - quantity } : p,
    ),
    entries: [entry, ...state.entries],
  };
}

function reportEntries(
  entries: Entry[],
  from: string,
  to: string,
  type: number,
) {
  return entries
    .filter(
      (e) =>
        (!from || e.date >= from) &&
        (!to || e.date <= to) &&
        (!type || Math.sign(e.value) === type),
    )
    .sort((a, b) => b.date.localeCompare(a.date));
}

// Vendas anteriores ao cadastro do cliente mantêm a descrição original.
function entryDescription(entry: Entry) {
  const customer = entry.sale?.customerName;
  return customer ? customer + " · " + entry.description : entry.description;
}

function cashCsv(entries: Entry[]) {
  function field(text: string) {
    // Não interpretar descrições como fórmulas no Excel.
    const safe = /^\s*[=+@-]/.test(text) ? "'" + text : text;
    return '"' + safe.replace(/"/g, '""') + '"';
  }
  const lines = entries.map((e) =>
    [
      e.date.split("-").reverse().join("/"),
      e.value > 0 ? "Entrada" : "Saída",
      field(entryDescription(e)),
      field(e.category),
      e.sale ? "Venda" : e.billId ? "Despesa" : "Manual",
      (e.value / 100).toFixed(2).replace(".", ","),
    ].join(";"),
  );
  return (
    "\uFEFFData;Tipo;Descrição;Categoria;Origem;Valor (R$)\r\n" +
    lines.join("\r\n") +
    "\r\n"
  );
}
