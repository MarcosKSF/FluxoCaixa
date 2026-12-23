const today = () => new Date().toLocaleDateString("sv-SE");
function $<T extends HTMLElement = HTMLElement>(selector: string): T {
  return document.querySelector<T>(selector)!;
}
const input = (id: string) => $<HTMLInputElement>(id);

// A aba mantém o evento da URL mesmo quando outra aba faz login.
const eventAccess = $<HTMLSelectElement>("#eventAccess");
const eventNumber = new URLSearchParams(location.search).get("evento") ?? "1";
let apiRoot = "/api/";
if (eventAccess) {
  if (!["1", "2"].includes(eventNumber)) {
    location.replace("?evento=1");
    throw Error("Evento inválido");
  }
  if (eventNumber === "2") apiRoot = "/api/evento2/";
  document.title = "Perfil " + eventNumber + " | Gestão financeira";
  eventAccess.value = eventNumber;
  eventAccess.onchange = () => location.replace("?evento=" + eventAccess.value);
  window.addEventListener("pageshow", () => {
    eventAccess.value = eventNumber;
  });
  const bar = document.createElement("div");
  bar.className = "eventBar";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Perfil do evento");
  for (const number of ["1", "2"]) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Perfil " + number;
    button.setAttribute("aria-pressed", String(number === eventNumber));
    button.onclick = () => {
      if (number === eventNumber || role !== "geral" || busy || submitting)
        return;
      if (
        (cart.size || editingSale || draft) &&
        !confirm("Descartar a comanda em edição e trocar de perfil?")
      )
        return;
      // Reiniciar a página descarta o estado e as consultas do perfil anterior.
      location.replace("?evento=" + number);
    };
    bar.append(button);
  }
  $("#identity").before(bar);
}

const money = (cents: number) =>
  (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
type Role = "geral" | "adminvendas" | "vendedor";
type Page = "admin" | "cash" | "expenses" | "stock" | "sales" | "accounts";
type View = {
  managerEmail?: string | null;
  resetRequired?: boolean;
  role: Role;
  email: string;
  state: Ledger;
  revision: number;
  vendors: { email: string }[];
};
let state: Ledger = { products: [], entries: [] };
let email = "",
  revision = -1,
  role: Role = "vendedor",
  dashboard = true,
  needsChoice = false;
let busy = false,
  polling = false;
const pages: Record<Role, Page[]> = {
  geral: ["admin", "cash", "expenses", "stock", "sales", "accounts"],
  adminvendas: ["stock", "sales", "accounts"],
  vendedor: ["sales"],
};
function navigate(page: Page) {
  if (!pages[role].includes(page)) return;
  for (const name of pages.geral) {
    $("#" + name).hidden = !pages[role].includes(name);
    $("#" + name).classList.toggle("active", page === name);
  }
  $("#notice").textContent = "";
  $("#finance").hidden = page !== "admin" && page !== "cash";
  // Só exibir a aba se o servidor oferecer suporte às despesas.
  $("#expenses").hidden = role !== "geral" || !state.bills;
  $("#bills").hidden = page !== "expenses";
  if (page === "expenses") renderBills();
  $("#inventory").hidden = page !== "stock";
  $("#selling").hidden = page !== "sales";
  $("#users").hidden = page !== "accounts";
  dashboard = page === "admin";
  $<HTMLSelectElement>("#filter").value = "0";
  if (!$("#finance").hidden) renderFinance();
}
async function api<T = View>(action: string, data: object): Promise<T> {
  const response = await fetch(apiRoot + action, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json();
  if (response.status === 401 && email) {
    location.reload();
    throw Error("Sessão encerrada.");
  }
  if (!response.ok) throw Error(result.error);
  return result;
}
type ProfileNames = { first: string; second: string };
let activeName = "Perfil " + eventNumber;
const namesForm = $<HTMLFormElement>("#profileNames");
const saveNames = $<HTMLButtonElement>("#profileNames button");
// O nome é apenas um rótulo. A rota e as permissões usam o número fixo do perfil.
function showNames(names: ProfileNames) {
  const labels = [names.first, names.second];
  activeName = labels[Number(eventNumber) - 1];
  document.title = activeName + " | Gestão financeira";
  labels.forEach((label, i) => {
    eventAccess.options[i].textContent = label;
    $(".eventBar").children[i].textContent = label;
  });
  input("#profileNames [name=first]").value = names.first;
  input("#profileNames [name=second]").value = names.second;
  $("#managerTitle").textContent = "Admin de Vendas · " + activeName;
  saveNames.disabled = false;
}
namesForm.onsubmit = async (e) => {
  e.preventDefault();
  if (role !== "geral" || busy) return;
  busy = true;
  saveNames.disabled = true;
  try {
    const fields = Object.fromEntries(new FormData(namesForm));
    showNames(await api<ProfileNames>("renameProfiles", fields));
    $("#nameStatus").textContent = "Nomes salvos.";
  } catch (err) {
    $("#nameStatus").textContent = (err as Error).message;
  } finally {
    busy = false;
    saveNames.disabled = false;
  }
};
namesForm.oninput = () => {
  $("#nameStatus").textContent = "";
};
// Uma consulta iniciada antes da venda pode terminar depois dela.
function applyState(view: View) {
  $("#sync").textContent = "";
  if (!view.state) return;
  if (email && email !== view.email) {
    location.reload();
    return;
  }
  if (view.revision < revision) return;
  const first = !email;
  email = view.email;
  revision = view.revision;
  role = view.role;
  if (eventAccess) $(".eventBar").hidden = role !== "geral";
  state = view.state;
  $("#identity").textContent =
    { geral: "Admin Geral", adminvendas: "AdminVendas", vendedor: "Vendedor" }[
      role
    ] +
    " · " +
    email +
    (role !== "geral" ? " · " + activeName : "");
  $("#general").hidden = role !== "geral";
  if (role === "geral") {
    const field = input("#password [name=email]");
    const current = view.managerEmail || "";
    if (first || field.defaultValue !== current) {
      field.defaultValue = current;
      field.value = current;
    }
    $("#managerTitle").textContent = "Admin de Vendas · " + activeName;
    $("#managerInfo").textContent = current
      ? "Conta atual: " +
        current +
        ". Salvar encerra as sessões deste Admin de Vendas."
      : "Crie a conta que vai gerenciar os vendedores deste perfil.";
    $("#password button").textContent = current
      ? "Atualizar acesso"
      : "Criar Admin de Vendas";
  }
  $("#team").hidden = role !== "adminvendas";
  $("#login").hidden = true;
  $("#panel").hidden = false;
  if (first) navigate(pages[role][0]);
  if (!$("#finance").hidden) renderFinance();
  if (!$("#bills").hidden) renderBills();
  renderTrade();
  $("#vendors").replaceChildren();
  $("#count").textContent =
    activeName + " · Vendedores · " + view.vendors.length + " de 5";
  $("#create").hidden = view.vendors.length >= 5;
  for (const v of view.vendors) {
    const row = document.createElement("div");
    row.className = "row";
    const button = document.createElement("button");
    button.textContent = "Revogar acesso";
    button.onclick = () => {
      if (confirm("Revogar acesso de " + v.email + "?"))
        send("remove", v, "Acesso revogado.");
    };
    const change = document.createElement("button");
    change.textContent = "Alterar senha";
    change.onclick = () => {
      const form = $<HTMLFormElement>("#resetVendor");
      form.reset();
      input("#resetVendor [name=email]").value = v.email;
      form.hidden = false;
      input("#resetVendor [name=password]").focus();
    };
    row.append(v.email, change, button);
    $("#vendors").append(row);
  }
}
async function refresh() {
  if (polling || busy) return;
  polling = true;
  try {
    applyState(await api("state", { email, revision }));
  } catch {
    if (email)
      $("#sync").textContent =
        "Sem atualização do servidor. Tentando reconectar…";
  } finally {
    polling = false;
  }
}
async function send(action: string, data: object, message: string) {
  if (busy) return false;
  busy = true;
  try {
    applyState(await api(action, data));
    $("#notice").textContent = message;
    return true;
  } catch (err) {
    alert((err as Error).message);
    return false;
  } finally {
    busy = false;
  }
}
$("#accounts").onclick = () => navigate("accounts");
$("#resetVendor").onreset = () => {
  $("#resetVendor").hidden = true;
};
for (const action of ["create", "password", "resetVendor"]) {
  $("#" + action).onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    if (
      await send(
        action,
        Object.fromEntries(new FormData(form)),
        action === "password"
          ? "Acesso do Admin de Vendas salvo em " + activeName + "."
          : action === "create"
            ? "Vendedor criado."
            : "Senha do vendedor atualizada.",
      )
    )
      form.reset();
  };
}
function line(parent: string, left: string, right: string) {
  const row = document.createElement("div");
  row.className = "row";
  const detail = document.createElement("b");
  detail.textContent = right;
  row.append(left, detail);
  $(parent).append(row);
  return row;
}
let editingSale: Entry | undefined;
const stockEditor = $<HTMLDialogElement>("#stockEditor");
let selectedStock: Product | undefined;
function editStock(product: Product) {
  selectedStock = product;
  const linked = state.entries.some((e) =>
    saleItems(e).some((i) => i.product === product.name),
  );
  input("#stockName").value = product.name;
  input("#stockName").readOnly = linked;
  $("#stockHint").hidden = !linked;
  input("#stockPrice").value = (product.price / 100).toFixed(2);
  input("#stockCount").value = String(product.stock);
  stockEditor.showModal();
}
$("#cancelStock").onclick = () => stockEditor.close();
$("#stockForm").onsubmit = async (e) => {
  e.preventDefault();
  if (!selectedStock || !canManageStockAndSales()) return;
  const product = {
    name: input("#stockName").value.trim(),
    price: Math.round(input("#stockPrice").valueAsNumber * 100),
    stock: input("#stockCount").valueAsNumber,
  };
  if (
    await send(
      "editStock",
      { originalProduct: selectedStock, product },
      "Estoque atualizado.",
    )
  )
    stockEditor.close();
};
// Reconstruído uma vez por atualização do estoque, não a cada tecla ou linha.
const catalogByName = new Map<string, Product>();
let staleSale = false;
function canManageStockAndSales() {
  return role === "geral" || role === "adminvendas";
}
const choice = $<HTMLSelectElement>("#choice");
function preview() {
  const p = catalogByName.get(choice.value);
  const qty = input("#qty");
  const left = p ? p.stock - (cart.get(p.name)?.quantity || 0) : 0;
  qty.max = String(Math.max(0, left));
  $("#available").textContent = staleSale
    ? "Venda alterada ou excluída. Cancele a alteração e confira o histórico."
    : p
      ? Math.max(0, left) + " disponíveis · " + money(p.price) + " por unidade"
      : "Nenhum produto disponível. Adicione unidades no estoque.";
  $("#sum").textContent = money((p?.price ?? 0) * (qty.valueAsNumber || 0));
  $<HTMLButtonElement>("#confirmSale").disabled = !p || !qty.validity.valid;
}
function renderTrade() {
  const selected = choice.value;
  if (selected) needsChoice = true;
  choice.replaceChildren();
  $("#names").replaceChildren();
  $("#products").textContent = state.products.length
    ? ""
    : "Nenhum produto cadastrado.";
  for (const p of state.products) {
    $("#names").append(new Option(p.name, p.name));
    const row = line(
      "#products",
      p.name,
      money(p.price) + " · " + p.stock + " un.",
    );
    if (canManageStockAndSales()) {
      const edit = document.createElement("button");
      edit.textContent = "Editar";
      edit.onclick = () => editStock(p);
      const remove = document.createElement("button");
      remove.textContent = "Excluir";
      remove.className = "deleteStock";
      remove.onclick = () => {
        if (
          confirm(
            "Excluir " +
              p.name +
              " do estoque? Serão removidas " +
              p.stock +
              " unidades. As vendas anteriores serão preservadas.",
          )
        )
          send(
            "deleteStock",
            { originalProduct: p },
            "Produto excluído do estoque.",
          );
      };
      row.append(edit, remove);
    }
  }
  const snapshot = saleCatalog(state, editingSale);
  staleSale = snapshot === null;
  const catalog = snapshot ?? [];
  catalogByName.clear();
  for (const product of catalog) catalogByName.set(product.name, product);
  for (const p of catalog) {
    if (p.stock) choice.add(new Option(p.name, p.name));
  }
  // Ao esgotar o produto, evita lançar a próxima venda em outro item por engano.
  if (choice.options.length && (selected || needsChoice)) {
    if (!catalog.some((p) => p.name === selected && p.stock)) {
      choice.add(new Option("Selecione um produto", ""), 0);
      choice.value = "";
      needsChoice = true;
    } else choice.value = selected;
  }
  renderCart();
  const sales = state.entries.filter((i) => i.sale);
  $("#history").textContent = sales.length ? "" : "Nenhuma venda registrada.";
  for (const sale of sales) {
    const row = line(
      "#history",
      sale.date.split("-").reverse().join("/") +
        " · " +
        entryDescription(sale) +
        (sale.sale && "paymentMethod" in sale.sale && sale.sale.paymentMethod
          ? " · " + sale.sale.paymentMethod
          : "") +
        (sale.seller ? " · " + sale.seller : ""),
      money(sale.value),
    );
    if (canManageStockAndSales() && !editingSale && sale.id) {
      const edit = document.createElement("button");
      edit.textContent = "Alterar";
      edit.onclick = () => beginSaleEdit(sale);
      const remove = document.createElement("button");
      remove.textContent = "Excluir";
      remove.className = "deleteSale";
      remove.onclick = async () => {
        if (
          !confirm(
            "Excluir a venda de " +
              money(sale.value) +
              "?\n" +
              sale.description +
              "\nOs produtos voltarão ao estoque e a entrada será retirada do caixa.",
          )
        )
          return;
        await send(
          "deleteSale",
          { id: sale.id, revision: sale.saleRevision ?? 0 },
          "Venda excluída e estoque recomposto.",
        );
      };
      row.append(edit, remove);
    }
  }
}
choice.onchange = input("#qty").oninput = preview;
input("#product").oninput = () => {
  const product = state.products.find(
    (p) =>
      p.name.toLowerCase() === input("#product").value.trim().toLowerCase(),
  );
  input("#price").value = product ? String(product.price / 100) : "";
};

$("#receive").onsubmit = async (e) => {
  e.preventDefault();
  if (
    await send(
      "receive",
      {
        name: input("#product").value,
        price: Math.round(input("#price").valueAsNumber * 100),
        quantity: input("#units").valueAsNumber,
      },
      "Estoque atualizado.",
    )
  )
    $<HTMLFormElement>("#receive").reset();
};
// O rascunho pertence à tela de vendas. A atualização automática não deve apagá-lo.
const cart = new Map<string, OrderItem>();
const review = $<HTMLDialogElement>("#review");
const finish = $<HTMLButtonElement>("#finishCart");
const closeCart = $<HTMLButtonElement>("#closeCart");
const customerName = input("#customerName");
const paymentMethod = $<HTMLSelectElement>("#paymentMethod");
for (const method of paymentMethods)
  paymentMethod.add(new Option(method, method));
paymentMethod.onchange = updateCart;
function resetCustomerAndPayment() {
  customerName.value = "";
  paymentMethod.value = "";
}
let orderId = "";
let submitting = false;
// Guarda a comanda ainda não fechada, inclusive se o administrador cancelar a alteração.
let draft:
  | { items: OrderItem[]; customer: string; payment: string; id: string }
  | undefined;
function beginSaleEdit(entry: Entry) {
  if (!canManageStockAndSales() || !entry.sale || editingSale || busy) return;
  draft = {
    items: Array.from(cart.values()),
    customer: customerName.value,
    payment: paymentMethod.value,
    id: orderId,
  };
  editingSale = entry;
  cart.clear();
  for (const item of saleItems(entry)) cart.set(item.product, { ...item });
  customerName.value = saleCustomer(entry) ?? "";
  paymentMethod.value =
    "paymentMethod" in entry.sale ? (entry.sale.paymentMethod ?? "") : "";
  $("#cartTitle").textContent = "Alterar venda · " + money(entry.value);
  $("#cancelSaleEdit").hidden = false;
  closeCart.textContent = "Revisar alteração";
  input("#qty").value = "1";
  renderTrade();
  $("#cartTitle").scrollIntoView({ block: "center" });
}
function endSaleEdit() {
  if (!draft) return;
  editingSale = undefined;
  cart.clear();
  for (const item of draft.items) cart.set(item.product, item);
  orderId = draft.id;
  customerName.value = draft.customer;
  paymentMethod.value = draft.payment;
  draft = undefined;
  $("#cartTitle").textContent = "Nova comanda";
  $("#cancelSaleEdit").hidden = true;
  closeCart.textContent = "Fechar comanda";
  renderTrade();
}
$("#cancelSaleEdit").onclick = endSaleEdit;
function cartTotal() {
  return Array.from(cart.values()).reduce(
    (sum, i) => sum + i.quantity * i.price,
    0,
  );
}
function available(item: OrderItem) {
  const p = catalogByName.get(item.product);
  return p && p.price === item.price ? p.stock : 0;
}
function cartValid() {
  return (
    cart.size > 0 &&
    Number.isSafeInteger(cartTotal()) &&
    Array.from(cart.values()).every(
      (i) =>
        Number.isSafeInteger(i.quantity) &&
        i.quantity > 0 &&
        i.quantity <= available(i),
    )
  );
}
function updateCart() {
  const valid = cartValid();
  closeCart.disabled = !valid;
  finish.disabled = submitting || !valid || !paymentMethod.value;
  $("#cartTotal").textContent = !cart.size
    ? "Comanda vazia"
    : valid
      ? "Total · " + money(cartTotal())
      : "Confira as quantidades, os preços e o estoque.";
  preview();
}
function renderCart() {
  const list = $("#cart");
  list.replaceChildren();
  for (const item of cart.values()) {
    const row = document.createElement("div");
    row.className = "cartLine";
    const title = document.createElement("span");
    title.textContent = item.product + " · " + money(item.price) + " un.";
    const qty = document.createElement("input");
    qty.type = "number";
    qty.min = "1";
    qty.max = String(available(item));
    qty.required = true;
    qty.value = String(item.quantity);
    qty.setAttribute("aria-label", "Quantidade de " + item.product);
    const subtotal = document.createElement("b");
    function refreshLine() {
      subtotal.textContent = qty.validity.valid
        ? money(item.price * item.quantity)
        : "Revise";
    }
    qty.oninput = () => {
      item.quantity = qty.valueAsNumber;
      refreshLine();
      updateCart();
    };
    refreshLine();
    const remove = document.createElement("button");
    remove.textContent = "Remover";
    remove.setAttribute("aria-label", "Remover " + item.product);
    remove.onclick = () => {
      cart.delete(item.product);
      if (!cart.size && !editingSale) resetCustomerAndPayment();
      renderCart();
    };
    row.append(title, qty, subtotal, remove);
    list.append(row);
  }
  updateCart();
}
$("#sell").onsubmit = (e) => {
  e.preventDefault();
  const p = catalogByName.get(choice.value);
  if (!p || !input("#qty").validity.valid) return;
  const old = cart.get(p.name);
  if (old && !Number.isSafeInteger(old.quantity)) return;
  if (!cart.size)
    orderId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("");
  cart.set(p.name, {
    product: p.name,
    price: p.price,
    quantity: (old?.quantity ?? 0) + input("#qty").valueAsNumber,
  });
  input("#qty").value = "1";
  renderCart();
};
closeCart.onclick = () => {
  if (!cartValid()) return;
  $("#reviewLines").replaceChildren();
  for (const i of cart.values()) {
    line(
      "#reviewLines",
      i.product + " · " + i.quantity + " × " + money(i.price),
      money(i.price * i.quantity),
    );
  }
  $("#reviewTotal").textContent = money(cartTotal());
  $("#reviewTitle").textContent = editingSale
    ? "Alterar venda"
    : "Confirmar venda";
  finish.textContent = editingSale ? "Salvar alterações" : "Confirmar venda";
  review.showModal();
};
$("#backCart").onclick = () => review.close();
review.oncancel = (e) => {
  if (submitting) e.preventDefault();
};
finish.onclick = async () => {
  if (
    submitting ||
    !cartValid() ||
    !review.open ||
    !paymentMethod.reportValidity()
  )
    return;
  submitting = true;
  const back = $<HTMLButtonElement>("#backCart");
  paymentMethod.disabled =
    customerName.disabled =
    finish.disabled =
    back.disabled =
      true;
  // Conserva o identificador se a resposta falhar, evitando uma segunda cobrança no retry.
  const success = await send(
    editingSale ? "editSale" : "checkout",
    {
      id: editingSale?.id,
      revision: editingSale?.saleRevision ?? 0,
      items: Array.from(cart.values()),
      orderId,
      customer: customerName.value.trim(),
      paymentMethod: paymentMethod.value,
    },
    editingSale ? "Venda alterada." : "Venda registrada.",
  );
  submitting = false;
  paymentMethod.disabled = customerName.disabled = back.disabled = false;
  if (success) {
    if (editingSale) endSaleEdit();
    else {
      cart.clear();
      resetCustomerAndPayment();
    }
    input("#qty").value = "1";
  } else await refresh();
  review.close();
  renderCart();
};
$("#stock").onclick = () => navigate("stock");
$("#sales").onclick = () => navigate("sales");
// O painel resume todas as entradas e saídas. O filtro se aplica apenas à tabela.
function renderFinance() {
  const {
    entries: items,
    income,
    expenses,
    settled,
    balance,
  } = financeSummary(state);
  $("#heading").textContent = dashboard
    ? "Painel administrativo"
    : "Fluxo de caixa";
  $("#overview").hidden = $("#more").hidden = !dashboard;
  $("#filter").hidden = dashboard;
  $("#titleList").textContent = dashboard
    ? "Últimas movimentações"
    : "Movimentações";
  const total = (list: Entry[]) => list.reduce((sum, i) => sum + i.value, 0);
  $("#cards").replaceChildren();
  for (const [label, value] of [
    ["Saldo total", balance],
    ["↗ Entradas", income],
    ["↘ Saídas", expenses],
  ] as const) {
    const card = document.createElement("article");
    card.textContent = label;
    const amount = document.createElement("strong");
    amount.textContent = money(value);
    card.append(amount);
    if (label === "Saldo total" && settled) {
      const note = document.createElement("small");
      note.textContent = "Inclui " + money(settled) + " em baixas de despesas";
      card.append(note);
    }
    $("#cards").append(card);
  }
  $("#bars").replaceChildren();
  for (const category of new Set(items.map((i) => i.category))) {
    const volume = items.reduce(
      (sum, i) => sum + (i.category === category ? Math.abs(i.value) : 0),
      0,
    );
    const row = document.createElement("div");
    const bar = document.createElement("meter");
    bar.max = income + expenses;
    bar.value = volume;
    row.append(category, bar, money(volume));
    $("#bars").append(row);
  }
  if (!items.length) $("#bars").textContent = "Sem movimentações.";
  const body = $<HTMLTableSectionElement>("tbody");
  body.replaceChildren();
  $("#report").hidden = dashboard;
  const rows = dashboard
    ? reportEntries(items, "", "", 0).slice(0, 4)
    : filteredEntries(items);
  if (!dashboard) {
    const invalid = invalidDates();
    $("#reportInfo").textContent = invalid
      ? "Confira as datas. A data inicial deve ser anterior ou igual à final."
      : rows.length +
        (rows.length === 1 ? " lançamento" : " lançamentos") +
        " · Entradas menos saídas: " +
        money(total(rows));
    $<HTMLButtonElement>("#exportCsv").disabled = invalid || !rows.length;
  }
  if (!rows.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = 5;
    cell.textContent = "Nenhuma movimentação encontrada.";
  }
  for (const item of rows) {
    const row = body.insertRow();
    for (const field of [
      item.date.split("-").reverse().join("/"),
      item.billId ? item.description + " · Despesa" : entryDescription(item),
      item.category,
      money(item.value),
    ]) {
      row.insertCell().textContent = field;
    }
    row.lastElementChild!.className = item.value > 0 ? "positive" : "negative";
    const actions = row.insertCell();
    // Excluir somente a receita de uma venda deixaria o estoque inconsistente.
    if (!dashboard && item.billId) {
      const bill = state.bills?.find((b) => b.id === item.billId);
      if (bill) {
        const open = document.createElement("button");
        open.textContent = "Ver despesa";
        open.onclick = () => {
          navigate("expenses");
          document
            .getElementById("bill-" + bill.id)
            ?.scrollIntoView({ block: "center" });
        };
        actions.append(open);
      }
    } else if (!dashboard && !item.sale) {
      const remove = document.createElement("button");
      remove.textContent = "Excluir";
      remove.onclick = () => {
        if (confirm("Excluir este lançamento?"))
          send("delete", { id: item.id }, "Lançamento excluído.");
      };
      const edit = document.createElement("button");
      edit.textContent = "Editar";
      edit.onclick = () => openEntry(item);
      actions.append(edit, remove);
    }
  }
}

const newPassword = input("#access [name=newPassword]");
function resetMode(enabled: boolean) {
  $("#newLabel").hidden = !enabled;
  newPassword.disabled = !enabled;
  newPassword.required = enabled;
  newPassword.value = "";
  $("#access button").textContent = enabled
    ? "Salvar nova senha e entrar"
    : "Entrar →";
}
const recoverButton = $<HTMLButtonElement>("#recover");
input("#access [name=email]").oninput = input(
  "#access [name=password]",
).oninput = () => {
  if (!newPassword.disabled) resetMode(false);
};
recoverButton.onclick = async () => {
  const address = input("#access [name=email]");
  if (!address.reportValidity()) return;
  recoverButton.disabled = true;
  $("#error").textContent = "";
  $("#recoveryStatus").textContent = "Solicitando recuperação…";
  try {
    await api("recover", { email: address.value.trim() });
    $("#recoveryStatus").textContent =
      "Se o e-mail for do Admin Geral, consulte a caixa de recuperação. Use a senha temporária no login em até 15 minutos.";
  } catch (err) {
    $("#recoveryStatus").textContent = (err as Error).message;
  } finally {
    recoverButton.disabled = false;
  }
};
$("#access").onsubmit = async (e) => {
  e.preventDefault();
  const form = e.target as HTMLFormElement;
  try {
    const result = await api("login", Object.fromEntries(new FormData(form)));
    $("#error").textContent = "";
    $("#recoveryStatus").textContent = "";
    if (result.resetRequired) {
      resetMode(true);
      newPassword.focus();
      return;
    }
    resetMode(false);
    form.reset();
    eventAccess.value = eventNumber;
    $("#error").textContent = "";
    applyState(await api("state", {}));
  } catch (err) {
    $("#error").textContent = (err as Error).message;
  }
};
$("#logout").onclick = async () => {
  try {
    await api("logout", {});
    location.reload();
  } catch {
    alert("Sem conexão. Tente sair novamente.");
  }
};
if (location.protocol === "file:") {
  $("#error").textContent =
    "Inicie o servidor com npm start e abra http://127.0.0.1:3030";
  $("#access button").setAttribute("disabled", "");
  $("#recover").hidden = true;
} else {
  api<ProfileNames>("profiles", {})
    .then(showNames)
    .catch(() => {
      $("#nameStatus").textContent =
        "Não foi possível carregar os nomes. Recarregue a página.";
    })
    .finally(refresh);
  setInterval(() => {
    if (email) refresh();
  }, 2000);
}

$("#admin").onclick = () => navigate("admin");
$("#cash").onclick = $("#more").onclick = () => navigate("cash");
const fromDate = input("#fromDate");
const toDate = input("#toDate");
function invalidDates() {
  return (
    !fromDate.validity.valid ||
    !toDate.validity.valid ||
    Boolean(fromDate.value && toDate.value && fromDate.value > toDate.value)
  );
}
function filteredEntries(entries = financeSummary(state).entries) {
  return invalidDates()
    ? []
    : reportEntries(
        entries,
        fromDate.value,
        toDate.value,
        Number($<HTMLSelectElement>("#filter").value),
      );
}
$("#filter").onchange = renderFinance;
fromDate.oninput = toDate.oninput = renderFinance;
$("#clearDates").onclick = () => {
  fromDate.value = toDate.value = "";
  renderFinance();
};
$("#exportCsv").onclick = () => {
  if (role !== "geral" || dashboard) return;
  const entries = filteredEntries();
  if (!entries.length) return;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob([cashCsv(entries)], { type: "text/csv;charset=utf-8" }),
  );
  link.download =
    (eventAccess ? "perfil-" + eventNumber + "_" : "") +
    "fluxo-caixa_" +
    (fromDate.value || "inicio") +
    "_a_" +
    (toDate.value || "fim") +
    ".csv";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
};
let editing: Entry | undefined;
$("#add").onclick = () => openEntry();
let paying: Bill | undefined;
let payBalance = 0;
function openEntry(item?: Entry, bill?: Bill, remaining = 0) {
  paying = bill;
  payBalance = remaining;
  editing = item;
  $("#entry h3").textContent = item ? "Editar lançamento" : "Novo lançamento";
  $("#entry button:last-child").textContent = item
    ? "Salvar alterações"
    : "Salvar";
  $<HTMLFormElement>("#entry").reset();
  input("[name=date]").value = item?.date ?? today();
  if (item) {
    input("#entry [name=description]").value = item.description;
    input("#entry [name=amount]").value = (Math.abs(item.value) / 100).toFixed(
      2,
    );
    $<HTMLSelectElement>("#entry [name=kind]").value = String(
      Math.sign(item.value),
    );
    $<HTMLSelectElement>("#entry [name=category]").value = item.category;
  }
  // O vínculo define descrição, categoria e sinal. Só data e valor são editáveis.
  const linked = Boolean(bill || item?.billId);
  for (const name of ["kind", "description", "category"])
    input("#entry [name=" + name + "]").disabled = linked;
  const amount = input("#entry [name=amount]");
  amount.max = bill ? (remaining / 100).toFixed(2) : "999999999";
  if (bill) {
    $("#entry h3").textContent = "Dar baixa · Saldo " + money(remaining);
    $("#entry button:last-child").textContent = "Confirmar baixa";
    input("#entry [name=kind]").value = "-1";
    input("#entry [name=description]").value = bill.description;
    input("#entry [name=category]").value = bill.category;
    amount.value = amount.max;
  }
  $<HTMLDialogElement>("dialog").showModal();
}
$("#cancel").onclick = () => $<HTMLDialogElement>("dialog").close();
$("#entry").onsubmit = async (e) => {
  e.preventDefault();
  const { date, description, category, kind, amount } = Object.fromEntries(
    new FormData(e.target as HTMLFormElement),
  ) as Record<string, string>;
  const value =
    Math.round(Number(amount) * 100) *
    (paying || editing?.billId ? -1 : Number(kind));
  if (paying) {
    if (
      await send(
        "pay",
        { id: paying.id, balance: payBalance, entry: { date, value } },
        "Baixa registrada. Saldo da despesa atualizado.",
      )
    )
      $<HTMLDialogElement>("dialog").close();
    return;
  }
  $<HTMLSelectElement>("#filter").value = "0";
  if (
    await send(
      editing ? "edit" : "entry",
      {
        id: editing?.id,
        original: editing,
        entry: {
          date,
          description: editing?.billId ? editing.description : description,
          category: editing?.billId ? editing.category : category,
          value,
        },
      },
      editing ? "Lançamento atualizado." : "Caixa atualizado.",
    )
  )
    $<HTMLDialogElement>("dialog").close();
};

const billDialog = $<HTMLDialogElement>("#billDialog");
let currentBill: Bill | undefined;
let billRevision = -1;
$("#expenses").onclick = () => navigate("expenses");
$("#newBill").onclick = () => openBill();
$("#cancelBill").onclick = () => billDialog.close();
function openBill(bill?: Bill) {
  currentBill = bill;
  billRevision = revision;
  $("#billTitle").textContent = bill ? "Editar despesa" : "Nova despesa";
  input("#billName").value = bill?.description ?? "";
  input("#billCategory").value = bill?.category ?? "Operação";
  input("#billAmount").value = bill ? (bill.amount / 100).toFixed(2) : "";
  input("#billDate").value = bill?.date ?? today();
  input("#billDue").value = bill?.due ?? "";
  billDialog.showModal();
}
$("#billForm").onsubmit = async (event) => {
  event.preventDefault();
  const bill = {
    description: input("#billName").value.trim(),
    category: input("#billCategory").value,
    amount: Math.round(input("#billAmount").valueAsNumber * 100),
    date: input("#billDate").value,
    due: input("#billDue").value,
  };
  if (
    await send(
      "bill",
      { id: currentBill?.id, bill, revision: billRevision },
      "Despesa salva.",
    )
  )
    billDialog.close();
};

function renderBills() {
  const list = $("#billList");
  const expanded = new Set(
    Array.from(list.querySelectorAll("details[open]"), (d) => d.id),
  );
  list.replaceChildren();
  let totalPaid = 0,
    pending = 0;
  function button(label: string, action: () => void) {
    const el = document.createElement("button");
    el.textContent = label;
    el.onclick = action;
    return el;
  }
  const displayDate = (date: string) => date.split("-").reverse().join("/");
  for (const bill of state.bills ?? []) {
    const payments = bill.payments ?? [];
    const remaining = billBalance(bill, payments);
    const paid = bill.amount - remaining;
    pending += remaining;
    totalPaid += paid;
    const label = billStatus(bill, remaining, today());
    const card = document.createElement("article");
    card.id = "bill-" + bill.id;
    const head = document.createElement("div");
    head.className = "row";
    const title = document.createElement("h3");
    title.textContent = bill.description;
    const status = document.createElement("strong");
    status.className =
      label === "Vencida" ? "negative" : !remaining ? "positive" : "";
    status.textContent = label;
    head.append(title, status);
    const info = document.createElement("p");
    info.textContent =
      bill.category +
      " · Lançamento " +
      displayDate(bill.date ?? today()) +
      " · " +
      (bill.due ? "Vencimento " + displayDate(bill.due) : "Sem vencimento");
    const values = document.createElement("p");
    values.textContent =
      "Total " +
      money(bill.amount) +
      " · Baixado " +
      money(paid) +
      " · Pendente " +
      money(remaining);
    const actions = document.createElement("div");
    actions.className = "row";
    if (remaining)
      actions.append(
        button("Dar baixa", () => openEntry(undefined, bill, remaining)),
      );
    actions.append(button("Editar despesa", () => openBill(bill)));
    if (!paid)
      actions.append(
        button("Excluir despesa", () => {
          if (confirm("Excluir a despesa " + bill.description + "?"))
            send("deleteBill", { id: bill.id }, "Despesa excluída.");
        }),
      );
    card.append(head, info, values, actions);
    if (paid) {
      const history = document.createElement("details");
      history.id = "payments-" + bill.id;
      history.open = expanded.has(history.id);
      const summary = document.createElement("summary");
      summary.textContent = "Histórico de baixas (" + payments.length + ")";
      history.append(summary);
      for (const entry of reportEntries(payments, "", "", 0)) {
        const row = document.createElement("div");
        row.className = "row";
        row.append(
          displayDate(entry.date) + " · " + money(-entry.value),
          button("Editar", () => openEntry(entry)),
          button("Excluir", () => {
            if (
              confirm(
                "Desfazer a baixa e aumentar a saída pelo valor correspondente?",
              )
            )
              send("delete", { id: entry.id }, "Baixa desfeita.");
          }),
        );
        history.append(row);
      }
      card.append(history);
    }
    list.append(card);
  }
  if (!list.childElementCount) list.textContent = "Nenhuma despesa cadastrada.";
  $("#billSummary").textContent =
    "Total baixado " + money(totalPaid) + " · Total pendente " + money(pending);
}
