// Valores monetários são inteiros em centavos. O estoque conta unidades indivisíveis.
type Product = { name: string; price: number; stock: number };
type Entry = {
  id?: string;
  seller?: string;
  sellerId?: string;
  date: string;
  description: string;
  category: string;
  value: number;
  sale?: { product: string; quantity: number; price: number };
};
type Ledger = { products: Product[]; entries: Entry[] };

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
): Ledger {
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
    sale: { product: name, quantity, price: product.price },
  };
  return {
    products: state.products.map((p) =>
      p === product ? { ...p, stock: p.stock - quantity } : p,
    ),
    entries: [entry, ...state.entries],
  };
}

function reportEntries(entries: Entry[], from: string, to: string, type: number) {
  return entries.filter(e => (!from || e.date >= from) && (!to || e.date <= to)
    && (!type || Math.sign(e.value) === type))
    .sort((a, b) => b.date.localeCompare(a.date));
}

function cashCsv(entries: Entry[]) {
  function field(text: string) {
    // Não interpretar descrições como fórmulas no Excel.
    const safe = /^\s*[=+@-]/.test(text) ? "'" + text : text;
    return '"' + safe.replace(/"/g, '""') + '"';
  }
  const lines = entries.map(e => [
    e.date.split("-").reverse().join("/"),
    e.value > 0 ? "Entrada" : "Saída",
    field(e.description), field(e.category),
    e.sale ? "Venda" : "Manual",
    (e.value / 100).toFixed(2).replace(".", ","),
  ].join(";"));
  return "\uFEFFData;Tipo;Descrição;Categoria;Origem;Valor (R$)\r\n" + lines.join("\r\n") + "\r\n";
}
