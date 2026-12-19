const today = () => new Date().toLocaleDateString("sv-SE");
function $<T extends HTMLElement = HTMLElement>(selector: string): T {
  return document.querySelector<T>(selector)!;
}
const input = (id: string) => $<HTMLInputElement>(id);

const money = (cents: number) =>
  (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
type Role = "geral" | "adminvendas" | "vendedor";
type Page = "admin" | "cash" | "expenses" | "stock" | "sales" | "accounts";
type View = {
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
async function api(action: string, data: object): Promise<View> {
  const response = await fetch("/api/" + action, {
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
  state = view.state;
  $("#identity").textContent =
    { geral: "Admin Geral", adminvendas: "AdminVendas", vendedor: "Vendedor" }[
      role
    ] +
    " · " +
    email;
  $("#general").hidden = role !== "geral";
  $("#team").hidden = role !== "adminvendas";
  $("#login").hidden = true;
  $("#panel").hidden = false;
  if (first) navigate(pages[role][0]);
  if (!$("#finance").hidden) renderFinance();
  if (!$("#bills").hidden) renderBills();
  renderTrade();
  $("#vendors").replaceChildren();
  $("#count").textContent = "Vendedores · " + view.vendors.length + " de 5";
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
          ? "Senha do AdminVendas atualizada."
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
}
const choice = $<HTMLSelectElement>("#choice");
function preview() {
  const p = state.products.find((p) => p.name === choice.value);
  const qty = input("#qty");
  qty.max = String(p?.stock ?? 0);
  $("#available").textContent = p
    ? p.stock + " disponíveis · " + money(p.price) + " por unidade"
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
    if (p.stock) choice.add(new Option(p.name, p.name));
    line("#products", p.name, money(p.price) + " · " + p.stock + " un.");
  }
  // Ao esgotar o produto, evita lançar a próxima venda em outro item por engano.
  if (choice.options.length && (selected || needsChoice)) {
    if (!state.products.some((p) => p.name === selected && p.stock)) {
      choice.add(new Option("Selecione um produto", ""), 0);
      choice.value = "";
      needsChoice = true;
    } else choice.value = selected;
  }
  preview();
  const sales = state.entries.filter((i) => i.sale);
  $("#history").textContent = sales.length ? "" : "Nenhuma venda registrada.";
  for (const sale of sales)
    line(
      "#history",
      sale.date.split("-").reverse().join("/") +
        " · " +
        entryDescription(sale) +
        (sale.seller ? " · " + sale.seller : ""),
      money(sale.value),
    );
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
$("#sell").onsubmit = async (e) => {
  e.preventDefault();
  if (
    await send(
      "sell",
      {
        customerName: input("#customerName").value.trim(),
        name: choice.value,
        quantity: input("#qty").valueAsNumber,
      },
      "Venda registrada.",
    )
  ) {
    input("#customerName").value = "";
    input("#qty").value = "1";
    preview();
  }
};
$("#stock").onclick = () => navigate("stock");
$("#sales").onclick = () => navigate("sales");
// O painel resume todas as entradas e saídas. O filtro se aplica apenas à tabela.
function renderFinance() {
  const items = state.entries;
  $("#heading").textContent = dashboard
    ? "Painel administrativo"
    : "Fluxo de caixa";
  $("#overview").hidden = $("#more").hidden = !dashboard;
  $("#filter").hidden = dashboard;
  $("#titleList").textContent = dashboard
    ? "Últimas movimentações"
    : "Movimentações";
  const total = (list: Entry[]) => list.reduce((sum, i) => sum + i.value, 0);
  const income = total(items.filter((i) => i.value > 0));
  const expenses = income - total(items);
  $("#cards").replaceChildren();
  for (const [label, value] of [
    ["Saldo total", income - expenses],
    ["↗ Entradas", income],
    ["↘ Saídas", expenses],
  ] as const) {
    const card = document.createElement("article");
    card.textContent = label;
    const amount = document.createElement("strong");
    amount.textContent = money(value);
    card.append(amount);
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
    : filteredEntries();
  if (!dashboard) {
    const invalid = invalidDates();
    $("#reportInfo").textContent = invalid
      ? "Confira as datas. A data inicial deve ser anterior ou igual à final."
      : rows.length +
        (rows.length === 1 ? " lançamento" : " lançamentos") +
        " · Total filtrado: " +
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
  refresh();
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
function filteredEntries() {
  return invalidDates()
    ? []
    : reportEntries(
        state.entries,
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
