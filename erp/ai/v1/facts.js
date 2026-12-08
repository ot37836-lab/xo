/* PetroCore ERP — AI report facts. Shared by the web app and the erp-ai edge function.
   Pure functions of the ERP state: facts(state, dept) and ruleReport(facts). */

export const DEPTS = ["sales", "manufacturing", "supply", "finance", "hr"];
export const DEPT_NAMES = { sales: "Sales", manufacturing: "Manufacturing", supply: "Supply Chain", finance: "Finance", hr: "HR", company: "Company", mgmt: "Management" };
export const ROLE_ACCESS = {
  gm: DEPTS, admin: DEPTS, guest: DEPTS,
  sales: ["sales", "supply"], prod: ["manufacturing", "supply"], buyer: ["supply", "manufacturing"], acct: ["finance", "sales"], hr: ["hr"],
};
export const canReport = (role, dept) => {
  const a = ROLE_ACCESS[role] || [];
  return dept === "company" ? DEPTS.every((d) => a.includes(d)) : a.includes(dept);
};

const r0 = (x) => Math.round(Number(x) || 0);
const r1 = (x) => Math.round((Number(x) || 0) * 10) / 10;
const sum = (a, f) => a.reduce((s, x) => s + (Number(f(x)) || 0), 0);
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
export const usd = (v) => (v < 0 ? "−$" : "$") + Math.abs(Math.round(v)).toLocaleString("en-US");
const qty = (q, u) => Math.round(q).toLocaleString("en-US") + " " + (u === "L" ? "L" : u + (q === 1 ? "" : "s"));
const RANK = { High: 0, Medium: 1, Low: 2 };

export function facts(S, dept) {
  const today = S.today || new Date().toISOString().slice(0, 10);
  const prod = (id) => S.products.find((p) => p.id === id) || { name: id, unit: "unit", recipe: [], batch: 1 };
  const mat = (id) => S.materials.find((m) => m.id === id) || { name: id, unit: "unit", stock: 0 };
  const cust = (id) => S.customers.find((c) => c.id === id) || { name: id };
  const sup = (id) => S.suppliers.find((s) => s.id === id) || { name: id };
  const emp = (id) => S.employees.find((e) => e.id === id) || { name: id };
  const user = (id) => (S.users.find((u) => u.id === id) || { name: id || "—" }).name;
  const f = S.finance;
  const profit = f.sales - f.cogs - f.salaries - f.other;
  const unpaid = S.invoices.filter((i) => i.status === "Unpaid");
  const overdue = unpaid.filter((i) => i.due < today).map((i) => ({ id: i.id, customer: cust(i.customer).name, amount: i.amount, due: i.due, daysOverdue: days(i.due, today) }));
  const AR = sum(unpaid, (i) => i.amount);
  const AP = sum(S.bills.filter((b) => b.status === "Unpaid"), (b) => b.amount);
  const payroll = sum(S.employees, (e) => e.salary);
  const openOrders = S.orders.filter((o) => ["Waiting for production", "Ready to deliver"].includes(o.status));
  const low = [...S.products.map((p) => ({ ...p, kind: "product" })), ...S.materials.map((m) => ({ ...m, kind: "raw material" }))].filter((x) => x.stock < x.min);
  const needs = (prd) => { const p = prod(prd.product); const k = prd.qty / (p.batch || 1); return (p.recipe || []).map((r) => { const m = mat(r.m); const need = r.q * k; return { material: m.name, need: r1(need), inWarehouse: m.stock, short: Math.max(0, r1(need - m.stock)), unit: m.unit }; }); };

  const out = { meta: { company: "PetroCore Oil Company (demo data)", sector: "Downstream oil & gas — refines and sells gasoline, diesel and motor oil", currency: "USD", today, department: DEPT_NAMES[dept] }, kpis: [], data: {}, signals: [] };
  const K = (label, value, fmt = "num", state = "") => out.kpis.push({ label, value, fmt, state });
  const sig = (level, text, action, owner) => out.signals.push({ level, text, action, owner });
  const D = out.data;

  if (dept === "sales") {
    K("Sales this month", f.sales, "usd");
    K("Open orders", openOrders.length, "num", openOrders.length ? "crit" : "");
    K("Customers owe us", AR, "usd");
    K("Overdue", sum(overdue, (i) => i.amount), "usd", overdue.length ? "neg" : "pos");
    D.orders = S.orders.map((o) => ({ id: o.id, date: o.date, customer: cust(o.customer).name, product: prod(o.product).name, quantity: qty(o.qty, prod(o.product).unit), value: r0(o.qty * o.price), status: o.status, productionOrder: o.prd || undefined }));
    D.customers = S.customers.map((c) => { const owes = sum(unpaid.filter((i) => i.customer === c.id), (i) => i.amount); return { name: c.name, type: c.type, city: c.city, creditLimit: c.limit, owes, creditUsedPct: r0((owes / c.limit) * 100), overdue: sum(overdue.filter((i) => i.customer === c.name), (i) => i.amount), ordersValue: r0(sum(S.orders.filter((o) => o.customer === c.id), (o) => o.qty * o.price)) }; });
    D.products = S.products.map((p) => ({ name: p.name, price: p.price, unitCost: p.cost, marginPct: r0(((p.price - p.cost) / p.price) * 100), stock: qty(p.stock, p.unit), minimum: qty(p.min, p.unit), belowMinimum: p.stock < p.min }));
    D.overdueInvoices = overdue;
    overdue.forEach((i) => sig("High", `${i.id} from ${i.customer} is ${i.daysOverdue} day${i.daysOverdue === 1 ? "" : "s"} overdue (${usd(i.amount)})`, `Call ${i.customer} today and hold new credit orders until ${i.id} is paid`, "Sales Officer + Accountant"));
    openOrders.forEach((o) => sig(o.status === "Waiting for production" ? "Medium" : "Low", `${o.id} for ${cust(o.customer).name} (${usd(o.qty * o.price)}) is ${o.status.toLowerCase()}`, o.status === "Waiting for production" ? `Confirm a delivery date for ${o.id} with Manufacturing and tell the customer` : `Deliver ${o.id} and send the invoice`, "Sales Officer"));
    D.customers.filter((c) => c.creditUsedPct >= 40).forEach((c) => sig(c.creditUsedPct >= 75 ? "High" : "Medium", `${c.name} is using ${c.creditUsedPct}% of its ${usd(c.creditLimit)} credit limit`, `Review the credit limit of ${c.name} before accepting more orders`, "Accountant"));
    S.products.filter((p) => p.stock < p.min).forEach((p) => sig("Medium", `${p.name} stock (${qty(p.stock, p.unit)}) is below the minimum of ${qty(p.min, p.unit)} — new orders may wait for production`, `Agree a production plan for ${p.name} so sales can promise delivery dates`, "Production Engineer"));
    const best = [...D.products].sort((a, b) => b.marginPct - a.marginPct)[0];
    if (best) sig("Low", `${best.name} has the best margin (${best.marginPct}%)`, `Push ${best.name} in the next customer visits`, "Sales Officer");
  }

  if (dept === "manufacturing") {
    const ps = S.production;
    const waiting = ps.filter((p) => ["Planned", "Waiting for materials", "Ready to start"].includes(p.status));
    K("In production", ps.filter((p) => p.status === "In production").length);
    K("Waiting to start", waiting.length, "num", ps.some((p) => p.status === "Waiting for materials") ? "crit" : "");
    K("Finished this month", ps.filter((p) => p.status === "Done").length, "num", "pos");
    K("Products below minimum", S.products.filter((p) => p.stock < p.min).length, "num", S.products.some((p) => p.stock < p.min) ? "neg" : "pos");
    D.productionOrders = ps.map((p) => ({ id: p.id, date: p.date, product: prod(p.product).name, quantity: qty(p.qty, prod(p.product).unit), status: p.status, forSalesOrder: p.order || "stock", cost: p.cost ? r0(p.cost) : undefined, materialsCheck: ["In production", "Done"].includes(p.status) ? undefined : needs(p) }));
    D.products = S.products.map((p) => ({ name: p.name, stock: qty(p.stock, p.unit), minimum: qty(p.min, p.unit), belowMinimum: p.stock < p.min, unitCost: p.cost, price: p.price, marginPct: r0(((p.price - p.cost) / p.price) * 100), recipePerBatch: `${qty(p.batch, p.unit)} needs ` + p.recipe.map((r) => `${qty(r.q, mat(r.m).unit)} ${mat(r.m).name}`).join(" + ") }));
    const staff = S.employees.filter((e) => e.dept === "manufacturing");
    D.plantStaff = { total: staff.length, present: staff.filter((e) => e.today === "Present").length, notAtWork: staff.filter((e) => e.today !== "Present").map((e) => `${e.name} (${e.job}) — ${e.today}`) };
    ps.filter((p) => p.status === "Waiting for materials" || (["Planned", "Ready to start"].includes(p.status) && needs(p).some((x) => x.short > 0))).forEach((p) => { const miss = needs(p).filter((x) => x.short > 0); sig("High", `${p.id} (${qty(p.qty, prod(p.product).unit)} ${prod(p.product).name}) can't start — missing ${miss.map((x) => `${qty(x.short, x.unit)} ${x.material}`).join(", ")}`, `Get the missing materials from Supply Chain and fix a start date for ${p.id}`, "Production Engineer"); });
    S.products.filter((p) => p.stock < p.min).forEach((p) => sig(openOrders.some((o) => o.product === p.id) ? "High" : "Medium", `${p.name} is below minimum (${qty(p.stock, p.unit)} of ${qty(p.min, p.unit)})`, `Plan a batch of ${p.name}`, "Production Engineer"));
    staff.filter((e) => e.today !== "Present").forEach((e) => sig(/Maintenance|Safety/.test(e.job) ? "Medium" : "Low", `${e.name} (${e.job}) is ${e.today.toLowerCase()} today`, /Maintenance/.test(e.job) ? `Make sure another technician covers ${e.name}'s maintenance work today` : `Check the shift plan covers ${e.name}'s absence`, "Production Engineer"));
    const worst = [...S.products].sort((a, b) => (a.price - a.cost) / a.price - (b.price - b.cost) / b.price)[0];
    if (worst) sig("Low", `${worst.name} has the lowest margin (${r0(((worst.price - worst.cost) / worst.price) * 100)}%)`, `Review the recipe and energy cost of ${worst.name}`, "Production Engineer");
  }

  if (dept === "supply") {
    const appr = S.pos.filter((p) => p.status === "Waiting for approval");
    K("Items below minimum", low.length, "num", low.length ? "neg" : "pos");
    K("Waiting for approval", appr.length, "num", appr.length ? "crit" : "");
    K("To receive", S.pos.filter((p) => p.status === "Approved").length);
    K("We owe suppliers", AP, "usd");
    D.materials = S.materials.map((m) => { const s = sup(m.supplier); return { name: m.name, stock: qty(m.stock, m.unit), minimum: qty(m.min, m.unit), belowMinimum: m.stock < m.min, unitCost: m.cost, supplier: s.name, leadTimeDays: s.days, supplierMinimumOrder: s.minOrder || undefined }; });
    D.purchaseOrders = S.pos.map((p) => ({ id: p.id, date: p.date, supplier: sup(p.supplier).name, item: `${qty(p.qty, mat(p.mat).unit)} ${mat(p.mat).name}`, total: r0(p.qty * p.price), status: p.status, createdBy: user(p.by), approvedBy: p.approvedBy ? user(p.approvedBy) : undefined }));
    D.purchaseRequests = S.tasks.filter((t) => t.kind === "buy" && t.status === "open").map((t) => ({ request: t.title, from: t.from }));
    D.productsInWarehouse = S.products.map((p) => ({ name: p.name, stock: qty(p.stock, p.unit), minimum: qty(p.min, p.unit), belowMinimum: p.stock < p.min }));
    D.controls = { approvalLimitUSD: 10000, rule: "POs above the limit need the General Manager; nobody approves their own PO", selfApprovalBlocked: !!S.flags.sod };
    S.materials.filter((m) => m.stock < m.min).forEach((m) => { const s = sup(m.supplier); const open = S.pos.some((p) => p.mat === m.id && ["Waiting for approval", "Approved"].includes(p.status)); sig(open ? "Medium" : "High", `${m.name} is below minimum (${qty(m.stock, m.unit)} of ${qty(m.min, m.unit)})${open ? " — a PO is already on the way" : ""}; ${s.name} needs ${s.days} day${s.days === 1 ? "" : "s"}`, open ? `Follow up the open PO for ${m.name} with ${s.name}` : `Create a purchase order for ${m.name}${s.minOrder ? ` (supplier minimum ${qty(s.minOrder, m.unit)})` : ""}`, "Purchasing Officer"); });
    appr.forEach((p) => sig("Medium", `${p.id} (${usd(p.qty * p.price)}) is waiting for the General Manager's approval`, `Approve or reject ${p.id} so the supplier can ship`, "General Manager"));
    D.purchaseRequests.forEach((r) => sig("Medium", `Open purchase request from ${r.from}: ${r.request}`, "Turn the request into a purchase order", "Purchasing Officer"));
    if (S.flags.sod) sig("Low", "The system blocked a buyer from approving her own purchase order (segregation of duties works)", "Keep the approval limit and the four-eyes rule", "General Manager");
    const crude = S.materials.find((m) => m.id === "CRUDE");
    if (crude) sig("Low", `Every raw material comes from a single supplier (e.g. crude oil only from ${sup(crude.supplier).name}, ${sup(crude.supplier).days}-day lead time)`, "Qualify a second supplier for crude oil", "Purchasing Officer");
  }

  if (dept === "finance") {
    K("Cash in bank", f.cash, "usd");
    K("Profit this month", profit, "usd", profit > 0 ? "pos" : "neg");
    K("Customers owe us", AR, "usd", overdue.length ? "crit" : "");
    K("We owe suppliers", AP, "usd");
    D.profitAndLoss = { sales: f.sales, costOfProductsSold: f.cogs, salaries: f.salaries, otherExpenses: f.other, profit, grossMarginPct: r1(((f.sales - f.cogs) / f.sales) * 100), netMarginPct: r1((profit / f.sales) * 100), payrollPosted: !!f.payrollDone, payrollWaitingForApproval: !!f.payrollPending, monthlyPayroll: payroll };
    D.customerInvoices = S.invoices.map((i) => ({ id: i.id, customer: cust(i.customer).name, amount: i.amount, due: i.due, status: i.status, daysOverdue: i.status === "Unpaid" && i.due < today ? days(i.due, today) : undefined }));
    D.supplierBills = S.bills.map((b) => ({ id: b.id, to: b.to, amount: b.amount, due: b.due, status: b.status, dueInDays: b.status === "Unpaid" ? days(today, b.due) : undefined }));
    D.liquidity = { cash: f.cash, receivables: AR, payables: AP, netPosition: f.cash + AR - AP, cashAfterPayingAllBillsAndPayroll: f.cash - AP - (f.payrollDone ? 0 : payroll) };
    overdue.forEach((i) => sig("High", `${i.id} from ${i.customer} is ${i.daysOverdue} day${i.daysOverdue === 1 ? "" : "s"} overdue (${usd(i.amount)})`, `Send a reminder for ${i.id} and escalate to Sales`, "Accountant"));
    S.bills.filter((b) => b.status === "Unpaid" && days(today, b.due) <= 30).forEach((b) => { const d = days(today, b.due); sig(d <= 7 ? "High" : "Medium", `${b.id} to ${b.to} (${usd(b.amount)}) is due in ${d} day${d === 1 ? "" : "s"}`, `Schedule payment of ${b.id} before ${b.due}`, "Accountant"); });
    if (!f.payrollDone) sig("Medium", `This month's profit does not include salaries yet (${usd(payroll)}) — real profit is about ${usd(profit - payroll)}`, "Approve payroll so profit shows the true number", "General Manager");
    sig(profit > 0 ? "Low" : "High", `Net margin is ${r1((profit / f.sales) * 100)}% on ${usd(f.sales)} sales`, profit > 0 ? "Keep cost of products sold under control" : "Review prices and costs this week", "Accountant");
  }

  if (dept === "hr") {
    const es = S.employees; const present = es.filter((e) => e.today === "Present").length;
    const waiting = S.leaves.filter((l) => l.status === "Waiting for HR");
    K("Employees", es.length);
    K("At work today", `${present}/${es.length}`, "text", present < es.length ? "crit" : "pos");
    K("Leave requests waiting", waiting.length, "num", waiting.length ? "crit" : "");
    K("Monthly salaries", payroll, "usd");
    D.byDepartment = ["mgmt", ...DEPTS].map((k) => { const g = es.filter((e) => e.dept === k); return { department: DEPT_NAMES[k], headcount: g.length, present: g.filter((e) => e.today === "Present").length, salaryCost: sum(g, (e) => e.salary) }; });
    D.notAtWorkToday = es.filter((e) => e.today !== "Present").map((e) => ({ name: e.name, department: DEPT_NAMES[e.dept], job: e.job, status: e.today }));
    D.leaveRequests = S.leaves.map((l) => ({ id: l.id, employee: emp(l.emp).name, department: DEPT_NAMES[emp(l.emp).dept], type: l.type, from: l.from, to: l.to, days: l.days, status: l.status }));
    D.payroll = { total: payroll, posted: !!f.payrollDone, waitingForApproval: !!f.payrollPending, asPctOfMonthlySales: r1((payroll / f.sales) * 100) };
    D.newHires = es.filter((e) => e.isNew).map((e) => ({ name: e.name, department: DEPT_NAMES[e.dept], job: e.job, salary: e.salary }));
    D.averageYearsOfService = r1(sum(es, (e) => new Date(today).getFullYear() - Number(e.since)) / es.length);
    waiting.forEach((l) => sig("Medium", `Leave ${l.id} for ${emp(l.emp).name} (${l.days} days from ${l.from}) is waiting for HR`, `Approve or reject ${l.id} after checking the shift plan`, "HR Specialist"));
    D.notAtWorkToday.forEach((e) => sig(e.department === "Manufacturing" ? "Medium" : "Low", `${e.name} (${e.job}, ${e.department}) is ${e.status.toLowerCase()} today`, e.status === "Absent" ? `Record why ${e.name} is absent and check if it repeats` : `Confirm who covers ${e.name}'s ${e.job.toLowerCase()} role`, "HR Specialist"));
    if (!f.payrollDone) sig(f.payrollPending ? "Medium" : "Low", f.payrollPending ? `Payroll (${usd(payroll)}) is waiting for the General Manager` : `Payroll for this month (${usd(payroll)}) has not been prepared yet`, f.payrollPending ? "Approve payroll before the pay date" : "Prepare payroll and send it for approval", f.payrollPending ? "General Manager" : "HR Specialist");
    const mf = D.byDepartment.find((d) => d.department === "Manufacturing");
    if (mf) sig("Low", `Manufacturing has ${mf.headcount} of ${es.length} employees (${r0((mf.headcount / es.length) * 100)}%) — the plant depends on few operators`, "Cross-train operators so absences don't stop production", "HR Specialist");
  }

  if (dept === "company") {
    K("Sales this month", f.sales, "usd");
    K("Profit this month", profit, "usd", profit > 0 ? "pos" : "neg");
    K("Cash in bank", f.cash, "usd");
    K("Items below minimum", low.length, "num", low.length ? "neg" : "pos");
    D.departments = {}; const seen = new Set();
    DEPTS.forEach((d) => { const x = facts(S, d); D.departments[DEPT_NAMES[d]] = { kpis: x.kpis.map((k) => ({ [k.label]: k.value })), topSignals: x.signals.filter((s) => s.level !== "Low").slice(0, 4).map((s) => `[${s.level}] ${s.text}`) }; x.signals.forEach((s) => { if (seen.has(s.text)) return; seen.add(s.text); out.signals.push({ ...s, text: `${DEPT_NAMES[d]}: ${s.text}` }); }); });
    D.recentActivity = (S.log || []).slice(0, 10).map((l) => `${l.t} · ${user(l.user)} · ${DEPT_NAMES[l.dept] || l.dept}: ${l.text}`);
    D.openTasks = (S.tasks || []).filter((t) => t.status === "open").map((t) => `${t.title} → ${user(t.who)}`);
  }

  out.signals.sort((a, b) => RANK[a.level] - RANK[b.level]);
  return out;
}

// Built-in analysis used when the AI service is not available. Same shape as the AI report.
export function ruleReport(F) {
  const name = F.meta.department;
  const sig = F.signals;
  const high = sig.filter((s) => s.level === "High");
  const fmt = (k) => (k.fmt === "usd" ? usd(k.value) : k.fmt === "num" ? Number(k.value).toLocaleString("en-US") : String(k.value));
  const headline = high.length ? `${name}: ${high.length} urgent issue${high.length === 1 ? "" : "s"} to fix` : sig.some((s) => s.level === "Medium") ? `${name} is on track, with a few points to watch` : `${name} is running smoothly`;
  const summary = `${F.kpis.slice(0, 3).map((k) => `${k.label}: ${fmt(k)}`).join(" · ")}.` + (high.length ? ` Most urgent: ${high[0].text}.` : sig.length ? ` Main point to watch: ${sig[0].text}.` : "");
  const good = [...F.kpis.filter((k) => k.state === "pos"), ...F.kpis.filter((k) => !k.state)].map((k) => `${k.label}: ${fmt(k)}`);
  const highlights = (good.length ? good : F.kpis.slice(0, 2).map((k) => `${k.label}: ${fmt(k)}`)).slice(0, 3);
  const risks = sig.filter((s) => s.level !== "Low").slice(0, 4).map((s) => ({ level: s.level, text: s.text }));
  const seen = new Set();
  const actions = sig.filter((s) => s.action && !seen.has(s.action) && seen.add(s.action)).slice(0, 4).map((s) => ({ owner: s.owner, text: s.action, when: s.level === "High" ? "Now" : s.level === "Medium" ? "This week" : "This month" }));
  const outlook = high.length ? `Fixing the ${high.length === 1 ? "urgent item" : `${high.length} urgent items`} this week keeps ${name} on plan.` : `No urgent issues; keep following the open items above.`;
  return { headline, summary, highlights, risks, actions, outlook };
}
