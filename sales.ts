// Valores monetários são inteiros em centavos. O estoque conta unidades indivisíveis.
type Product = { name: string; price: number; stock: number };
type OrderItem = { product: string; quantity: number; price: number };
const paymentMethods = [
  "Débito",
  "Crédito",
  "Pix",
  "Dinheiro",
  "Vale",
] as const;
type PaymentMethod = (typeof paymentMethods)[number];
type Entry = {
  id?: string;
  billId?: string;
  seller?: string;
  sellerId?: string;
  saleRevision?: number;
  date: string;
  description: string;
  category: string;
  value: number;
  sale?:
    | (OrderItem & { customerName?: string })
    | {
        items: OrderItem[];
        orderId: string;
        paymentMethod?: PaymentMethod;
        customerName?: string;
        customer?: string;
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

// A API local e a online retornam o saldo pendente em entries e as baixas em bills.
// Para os movimentos, substitua cada saldo pelo lançamento original, inclusive após quitação.
// Nunca grave essa projeção no banco nem conte as baixas como receitas.
function financeSummary(state: Ledger) {
  const bills = state.bills ?? [];
  const ids = new Set(bills.map((bill) => bill.id));
  const entries = state.entries.filter((e) => !e.billId || !ids.has(e.billId));
  let settled = 0;
  for (const bill of bills) {
    settled += bill.amount - billBalance(bill, bill.payments ?? []);
    entries.push({
      id: bill.id,
      billId: bill.id,
      date: bill.date ?? "2026-12-19",
      description: bill.description,
      category: bill.category,
      value: -bill.amount,
    });
  }
  let income = 0,
    expenses = 0;
  for (const entry of entries) {
    if (entry.value > 0) income += entry.value;
    else expenses -= entry.value;
  }
  return {
    entries,
    income,
    expenses,
    settled,
    balance: income - expenses + settled,
  };
}

// Somente para leitura. Mantém o formato de resposta compatível com o Supabase.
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

// Uma comanda gera uma única receita. Valide todos os itens antes de aplicar qualquer baixa.
function checkout(
  state: Ledger,
  items: OrderItem[],
  date: string,
  orderId: string,
  paymentMethod: PaymentMethod,
  customer = "",
  originalSale?: Entry,
): Ledger {
  if (!paymentMethods.includes(paymentMethod))
    throw Error("Confira a forma de pagamento.");
  if (typeof customer !== "string" || customer.trim().length > 80)
    throw Error("Confira o nome do cliente.");
  customer = customer.trim();
  if (
    !Array.isArray(items) ||
    !items.length ||
    typeof orderId !== "string" ||
    !/^[a-f0-9]{32}$/.test(orderId)
  )
    throw Error("Confira a comanda.");
  if (
    state.entries.some(
      (e) => e.sale && "orderId" in e.sale && e.sale.orderId === orderId,
    )
  )
    throw Error("Confira o histórico. Esta comanda já foi registrada.");
  const products = new Map(state.products.map((p) => [p.name, p]));
  const sold = new Map<string, OrderItem>();
  let value = 0;
  for (const item of items) {
    const p = products.get(item?.product);
    const price =
      (originalSale &&
        saleItems(originalSale).find((i) => i.product === p?.name)?.price) ??
      p?.price;
    if (!p || !price || sold.has(p.name) || item.price !== price)
      throw Error("Confira produtos e preços da comanda.");
    validateUnits(item.quantity);
    if (item.quantity > p.stock)
      throw Error("Estoque insuficiente para " + p.name + ".");
    value += item.quantity * price;
    if (!Number.isSafeInteger(value)) throw Error("Valor acima do limite.");
    sold.set(p.name, {
      product: p.name,
      quantity: item.quantity,
      price,
    });
  }
  const lines = Array.from(sold.values());
  const entry: Entry = {
    date,
    category: "Vendas",
    value,
    description: lines.map((i) => i.quantity + " × " + i.product).join(" · "),
    sale: {
      items: lines,
      orderId,
      paymentMethod,
      ...(customer ? { customer } : {}),
    },
  };
  return {
    ...state,
    products: state.products.map((p) => ({
      ...p,
      stock: p.stock - (sold.get(p.name)?.quantity ?? 0),
    })),
    entries: [entry, ...state.entries],
  };
}

// Aceita tanto vendas avulsas antigas quanto comandas com vários itens.
function saleItems(entry: Entry): OrderItem[] {
  if (!entry.sale) return [];
  return "items" in entry.sale ? entry.sale.items : [entry.sale];
}

// Reconstitui o estoque em memória. O servidor só persiste depois de validar a correção inteira.
function reverseSale(state: Ledger, entry: Entry): Ledger {
  if (!entry.sale || !state.entries.includes(entry))
    throw Error("Confira a venda.");
  let restored = state;
  for (const item of saleItems(entry)) {
    // Uma exclusão da venda devolve as unidades sem desfazer reajustes de preço.
    const current = restored.products.find(
      (p) => p.name.toLowerCase() === item.product.toLowerCase(),
    );
    restored = receive(
      restored,
      item.product,
      current?.price ?? item.price,
      item.quantity,
    );
  }
  return { ...restored, entries: state.entries.filter((e) => e !== entry) };
}

// A atualização automática substitui os objetos do estado. Busque a venda por ID
// e nunca reutilize o saldo de uma versão que outro administrador já corrigiu.
function saleCatalog(state: Ledger, editingSale?: Entry): Product[] | null {
  if (!editingSale) return state.products;
  const current = state.entries.find((e) => e.id === editingSale.id && e.sale);
  if (!current || current.saleRevision !== editingSale.saleRevision)
    return null;
  const originals = new Map(
    saleItems(current).map((i) => [i.product, i.price]),
  );
  return reverseSale(state, current).products.map((p) => ({
    ...p,
    price: originals.get(p.name) ?? p.price,
  }));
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

// Vendas avulsas usam customerName. Comandas podem identificar o cliente com customer.
function saleCustomer(entry: Entry) {
  const sale = entry.sale;
  return sale && "items" in sale
    ? (sale.customer ?? sale.customerName)
    : sale?.customerName;
}

// Vendas anteriores ao cadastro do cliente mantêm a descrição original.
function entryDescription(entry: Entry) {
  const customer = saleCustomer(entry);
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
