'use strict';
// Financial report generators. Every figure is derived from posted journal entries
// (or posted sub-ledger documents that are themselves backed by journal entries).
const db = require('./db');
const ledger = require('./ledger');
const { fromMinor, today, addDays, monthsBetween, endOfMonth, daysBetween, bad } = require('./util');

const M = fromMinor;
const PL_GROUPS = [
  ['revenue', 'Revenue'], ['cost_of_sales', 'Cost of Sales'], ['expense', 'Operating Expenses'], ['other_income', 'Other Income'], ['other_expense', 'Other Expenses'],
];
const creditNature = (t) => ['revenue', 'other_income', 'liability', 'equity'].includes(t);
const accounts = () => db.all('SELECT * FROM accounts ORDER BY code');
const fyStart = (d) => { const p = ledger.periodFor(d); return p ? db.one('SELECT start_date FROM fiscal_years WHERE id=?', p.fiscal_year_id).start_date : d.slice(0, 4) + '-01-01'; };

// ---- Core computations (minor units) ---------------------------------------
function plCompute(from, to, f = {}) {
  const bal = ledger.balances({ from, to, department_id: f.department_id, title_id: f.title_id, excludeClosing: true });
  const groups = {}; const totals = {};
  for (const [t] of PL_GROUPS) { groups[t] = []; totals[t] = 0; }
  for (const a of accounts()) {
    if (!groups[a.type] || a.is_header) continue;
    if (f.hidePayroll && a.sensitivity === 'payroll') continue;
    const b = bal.get(a.id); if (!b) continue;
    const amt = creditNature(a.type) ? b.credit - b.debit : b.debit - b.credit;
    if (amt === 0) continue;
    groups[a.type].push({ id: a.id, code: a.code, name: a.name, amount: amt });
    totals[a.type] += amt;
  }
  // Payroll is still included in totals even when hidden line-by-line.
  if (f.hidePayroll) {
    const pay = accounts().filter(a => a.sensitivity === 'payroll' && groups[a.type]);
    let s = 0; for (const a of pay) { const b = bal.get(a.id); if (b) s += b.debit - b.credit; }
    if (s) { groups.expense.push({ id: null, code: '', name: 'Staff costs (restricted detail)', amount: s }); totals.expense += s; }
  }
  const gross = totals.revenue - totals.cost_of_sales;
  const operating = gross - totals.expense;
  const net = operating + totals.other_income - totals.other_expense;
  return { groups, totals, gross, operating, net };
}

function bsCompute(asOf) {
  const bal = ledger.balances({ to: asOf });
  const out = { asset: [], liability: [], equity: [] }; const tot = { asset: 0, liability: 0, equity: 0 }; let earnings = 0;
  for (const a of accounts()) {
    if (a.is_header) continue;
    const b = bal.get(a.id); if (!b) continue;
    if (out[a.type]) {
      const amt = a.type === 'asset' ? b.debit - b.credit : b.credit - b.debit;
      if (amt === 0) continue;
      out[a.type].push({ id: a.id, code: a.code, name: a.name, amount: amt, parent_id: a.parent_id, cf: a.cf_category }); tot[a.type] += amt;
    } else earnings += b.credit - b.debit; // unclosed P&L = current year earnings
  }
  return { rows: out, tot, earnings };
}

function cashAccounts() { return accounts().filter(a => a.cf_category === 'cash' && !a.is_header); }
function cashBalance(asOf) { return cashAccounts().reduce((s, a) => s + ledger.accountBalance(a.id, asOf), 0); }

// ---- Report builders (return {title, subtitle, columns, rows, notes}) ----------
const R = {};
const moneyCol = (key, label) => ({ key, label, type: 'money' });
const sec = (label, extra = {}) => ({ name: label, _type: 'section', ...extra });

R.pl = (p, ctx) => {
  const from = p.from || fyStart(p.to || today()), to = p.to || today();
  const cur = plCompute(from, to, { department_id: p.department_id, title_id: p.title_id, hidePayroll: ctx.hidePayroll });
  const days = daysBetween(from, to) + 1;
  const pfrom = addDays(from, -days), pto = addDays(from, -1);
  const prev = p.compare === 'none' ? null : plCompute(pfrom, pto, { department_id: p.department_id, title_id: p.title_id, hidePayroll: ctx.hidePayroll });
  const cols = [{ key: 'name', label: 'Account' }, moneyCol('amount', `${from} to ${to}`)];
  if (prev) cols.push(moneyCol('prev', `Prior period (${pfrom} to ${pto})`), { key: 'change', label: 'Change %', type: 'pct' });
  const rows = [];
  const ch = (a, b) => b ? (a - b) / Math.abs(b) * 100 : null;
  const pushGroup = (t, label) => {
    rows.push(sec(label));
    const prevMap = new Map(prev ? prev.groups[t].map(x => [x.name, x.amount]) : []);
    const names = new Set([...cur.groups[t].map(x => x.name), ...(prev ? prev.groups[t].map(x => x.name) : [])]);
    for (const n of names) { const a = (cur.groups[t].find(x => x.name === n) || {}).amount || 0; const b = prevMap.get(n) || 0; rows.push({ name: n, amount: M(a), prev: prev ? M(b) : undefined, change: prev ? ch(a, b) : undefined, _indent: 1 }); }
    rows.push({ name: `Total ${label}`, amount: M(cur.totals[t]), prev: prev ? M(prev.totals[t]) : undefined, change: prev ? ch(cur.totals[t], prev.totals[t]) : undefined, _type: 'total' });
  };
  pushGroup('revenue', 'Revenue'); pushGroup('cost_of_sales', 'Cost of Sales');
  rows.push({ name: 'GROSS PROFIT', amount: M(cur.gross), prev: prev ? M(prev.gross) : undefined, change: prev ? ch(cur.gross, prev.gross) : undefined, _type: 'grand' });
  pushGroup('expense', 'Operating Expenses');
  rows.push({ name: 'OPERATING PROFIT', amount: M(cur.operating), prev: prev ? M(prev.operating) : undefined, change: prev ? ch(cur.operating, prev.operating) : undefined, _type: 'grand' });
  if (cur.groups.other_income.length || (prev && prev.groups.other_income.length)) pushGroup('other_income', 'Other Income');
  if (cur.groups.other_expense.length || (prev && prev.groups.other_expense.length)) pushGroup('other_expense', 'Other Expenses');
  rows.push({ name: cur.net >= 0 ? 'NET PROFIT' : 'NET LOSS', amount: M(cur.net), prev: prev ? M(prev.net) : undefined, change: prev ? ch(cur.net, prev.net) : undefined, _type: 'grand' });
  const rev = cur.totals.revenue;
  return { title: 'Profit and Loss Statement', subtitle: `For the period ${from} to ${to}${p.department_id ? ' · Department: ' + (db.one('SELECT name FROM departments WHERE id=?', p.department_id) || {}).name : ''}${p.title_id ? ' · Title: ' + (db.one('SELECT title FROM titles WHERE id=?', p.title_id) || {}).title : ''}`, columns: cols, rows,
    summary: { revenue: M(rev), gross_profit: M(cur.gross), net_profit: M(cur.net), gross_margin: rev ? cur.gross / rev * 100 : 0, net_margin: rev ? cur.net / rev * 100 : 0 },
    notes: ['Amounts in Ghana cedis (GHS). Sales discounts are shown as negative revenue.'] };
};

R.bs = (p) => {
  const asOf = p.as_of || p.to || today();
  const { rows: g, tot, earnings } = bsCompute(asOf);
  const rows = [];
  const parentName = (id) => (db.one('SELECT name FROM accounts WHERE id=?', id) || {}).name;
  const group = (list) => { const m = new Map(); for (const r of list) { const k = parentName(r.parent_id) || 'Other'; if (!m.has(k)) m.set(k, []); m.get(k).push(r); } return m; };
  rows.push(sec('ASSETS'));
  for (const [k, list] of group(g.asset)) { rows.push({ name: k, _type: 'subtotal', _indent: 1 }); for (const r of list) rows.push({ name: `${r.code} ${r.name}`, amount: M(r.amount), _indent: 2 }); rows.push({ name: `Total ${k}`, amount: M(list.reduce((s, r) => s + r.amount, 0)), _indent: 1, _type: 'subtotal' }); }
  rows.push({ name: 'TOTAL ASSETS', amount: M(tot.asset), _type: 'grand' });
  rows.push(sec('LIABILITIES'));
  for (const [k, list] of group(g.liability)) { rows.push({ name: k, _type: 'subtotal', _indent: 1 }); for (const r of list) rows.push({ name: `${r.code} ${r.name}`, amount: M(r.amount), _indent: 2 }); rows.push({ name: `Total ${k}`, amount: M(list.reduce((s, r) => s + r.amount, 0)), _indent: 1, _type: 'subtotal' }); }
  rows.push({ name: 'TOTAL LIABILITIES', amount: M(tot.liability), _type: 'total' });
  rows.push(sec('EQUITY'));
  for (const r of g.equity) rows.push({ name: `${r.code} ${r.name}`, amount: M(r.amount), _indent: 2 });
  rows.push({ name: 'Current year earnings (unclosed profit/loss)', amount: M(earnings), _indent: 2 });
  rows.push({ name: 'TOTAL EQUITY', amount: M(tot.equity + earnings), _type: 'total' });
  rows.push({ name: 'TOTAL LIABILITIES AND EQUITY', amount: M(tot.liability + tot.equity + earnings), _type: 'grand' });
  const diff = tot.asset - (tot.liability + tot.equity + earnings);
  return { title: 'Balance Sheet (Statement of Financial Position)', subtitle: `As at ${asOf}`, columns: [{ key: 'name', label: 'Account' }, moneyCol('amount', 'GHS')], rows,
    summary: { assets: M(tot.asset), liabilities: M(tot.liability), equity: M(tot.equity + earnings), balanced: diff === 0 },
    notes: [diff === 0 ? 'Check: Assets = Liabilities + Equity ✓' : `WARNING: out of balance by ${M(diff)}`] };
};

R.cf = (p) => {
  const from = p.from || fyStart(p.to || today()), to = p.to || today();
  const pl = plCompute(from, to);
  const bal = ledger.balances({ from, to, excludeClosing: true });
  const sections = { operating: [], investing: [], financing: [], none: [] };
  for (const a of accounts()) {
    if (a.is_header || !['asset', 'liability', 'equity'].includes(a.type) || a.cf_category === 'cash') continue;
    const b = bal.get(a.id); if (!b) continue;
    const effect = b.credit - b.debit; if (!effect) continue;
    sections[a.cf_category].push({ name: a.type === 'asset' ? `${effect > 0 ? 'Decrease' : 'Increase'} in ${a.name}` : `${effect > 0 ? 'Increase' : 'Decrease'} in ${a.name}`, amount: effect, acc: a });
  }
  for (const s of sections.operating) if (s.acc.system_key === 'accum_depr') s.name = 'Add back: depreciation';
  const rows = [], tot = {};
  rows.push(sec('Cash flows from operating activities'));
  rows.push({ name: 'Net profit for the period', amount: M(pl.net), _indent: 1 });
  rows.push({ name: 'Adjustments for working capital and non-cash items:', _indent: 1 });
  for (const s of sections.operating) rows.push({ name: s.name, amount: M(s.amount), _indent: 2 });
  tot.operating = pl.net + sections.operating.reduce((x, s) => x + s.amount, 0);
  rows.push({ name: 'Net cash from operating activities', amount: M(tot.operating), _type: 'total' });
  rows.push(sec('Cash flows from investing activities'));
  for (const s of sections.investing) rows.push({ name: s.name.replace('Increase in', 'Purchase of').replace('Decrease in', 'Disposal of'), amount: M(s.amount), _indent: 1 });
  tot.investing = sections.investing.reduce((x, s) => x + s.amount, 0);
  rows.push({ name: 'Net cash from investing activities', amount: M(tot.investing), _type: 'total' });
  rows.push(sec('Cash flows from financing activities'));
  for (const s of [...sections.financing, ...sections.none]) rows.push({ name: s.acc.cf_category === 'none' ? `${s.acc.name} (opening balances / equity adjustments)` : s.name, amount: M(s.amount), _indent: 1 });
  tot.financing = [...sections.financing, ...sections.none].reduce((x, s) => x + s.amount, 0);
  rows.push({ name: 'Net cash from financing activities', amount: M(tot.financing), _type: 'total' });
  const net = tot.operating + tot.investing + tot.financing;
  const open = cashBalance(addDays(from, -1)), close = cashBalance(to);
  rows.push({ name: 'NET INCREASE / (DECREASE) IN CASH', amount: M(net), _type: 'grand' });
  rows.push({ name: 'Cash and cash equivalents at beginning of period', amount: M(open) });
  rows.push({ name: 'CASH AND CASH EQUIVALENTS AT END OF PERIOD', amount: M(open + net), _type: 'grand' });
  return { title: 'Cash Flow Statement (Indirect Method)', subtitle: `For the period ${from} to ${to}`, columns: [{ key: 'name', label: 'Description' }, moneyCol('amount', 'GHS')], rows,
    summary: { operating: M(tot.operating), investing: M(tot.investing), financing: M(tot.financing), net: M(net), closing: M(close) },
    notes: [open + net === close ? 'Check: reconciles to cash and bank ledger balances ✓' : `WARNING: does not reconcile to cash ledger (${M(close)})`] };
};

R.tb = (p, ctx) => {
  const asOf = p.as_of || p.to || today();
  const bal = ledger.balances({ to: asOf });
  const rows = []; let td = 0, tc = 0;
  for (const a of accounts()) {
    if (a.is_header) continue; const b = bal.get(a.id); if (!b) continue;
    const net = b.debit - b.credit; if (!net) continue;
    const hide = ctx.hidePayroll && a.sensitivity === 'payroll';
    rows.push({ code: a.code, name: hide ? 'Restricted account' : a.name, type: a.type.replace('_', ' '), debit: net > 0 ? M(net) : null, credit: net < 0 ? M(-net) : null });
    if (net > 0) td += net; else tc -= net;
  }
  rows.push({ code: '', name: 'TOTALS', debit: M(td), credit: M(tc), _type: 'grand' });
  return { title: 'Trial Balance', subtitle: `As at ${asOf}`, columns: [{ key: 'code', label: 'Code' }, { key: 'name', label: 'Account' }, { key: 'type', label: 'Type' }, moneyCol('debit', 'Debit'), moneyCol('credit', 'Credit')], rows,
    summary: { debits: M(td), credits: M(tc), balanced: td === tc }, notes: [td === tc ? 'Debits equal credits ✓' : 'WARNING: trial balance does not agree'] };
};

function ledgerRows(accountIds, from, to, opts = {}) {
  const rows = [];
  for (const id of accountIds) {
    const a = db.one('SELECT * FROM accounts WHERE id=?', id);
    const open = ledger.accountBalance(id, addDays(from, -1));
    const lines = db.all(`SELECT e.date, e.ref, e.description, l.memo, l.debit, l.credit FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id WHERE l.account_id=? AND e.date BETWEEN ? AND ? ORDER BY e.date, e.id`, id, from, to);
    if (!lines.length && !open && opts.skipEmpty) continue;
    rows.push({ date: '', ref: '', description: `${a.code} ${a.name}`, _type: 'section' });
    rows.push({ date: from, ref: '', description: 'Opening balance', balance: M(open) });
    let bal = open, d = 0, c = 0;
    for (const l of lines) { bal += a.normal_balance === 'debit' ? l.debit - l.credit : l.credit - l.debit; d += l.debit; c += l.credit; rows.push({ date: l.date, ref: l.ref, description: l.description + (l.memo && opts.memo !== false ? ` – ${l.memo}` : ''), debit: l.debit ? M(l.debit) : null, credit: l.credit ? M(l.credit) : null, balance: M(bal) }); }
    rows.push({ date: to, ref: '', description: 'Closing balance', debit: M(d), credit: M(c), balance: M(bal), _type: 'total' });
  }
  return rows;
}
const ledgerCols = (dr = 'Debit', cr = 'Credit') => [{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Ref' }, { key: 'description', label: 'Description' }, moneyCol('debit', dr), moneyCol('credit', cr), moneyCol('balance', 'Balance')];

R.gl = (p, ctx) => {
  const from = p.from || fyStart(p.to || today()), to = p.to || today();
  let ids = p.account_id ? [Number(p.account_id)] : accounts().filter(a => !a.is_header).map(a => a.id);
  ids = ids.filter(id => ctx.accountVisible(db.one('SELECT * FROM accounts WHERE id=?', id)));
  return { title: 'General Ledger', subtitle: `${from} to ${to}`, columns: ledgerCols(), rows: ledgerRows(ids, from, to, { skipEmpty: true }) };
};
R.cashbook = (p) => {
  const from = p.from || fyStart(p.to || today()), to = p.to || today();
  const ids = db.all("SELECT gl_account_id FROM bank_accounts WHERE kind='cash'").map(r => r.gl_account_id);
  return { title: 'Cash Book', subtitle: `${from} to ${to}`, columns: ledgerCols('Receipts', 'Payments'), rows: ledgerRows(ids, from, to) };
};
R.bankbook = (p) => {
  const from = p.from || fyStart(p.to || today()), to = p.to || today();
  const ids = db.all(`SELECT gl_account_id FROM bank_accounts WHERE kind IN ('bank','mobile_money') ${p.register_id ? 'AND id=?' : ''}`, ...(p.register_id ? [p.register_id] : [])).map(r => r.gl_account_id);
  return { title: 'Bank Book', subtitle: `${from} to ${to}`, columns: ledgerCols('Deposits', 'Withdrawals'), rows: ledgerRows(ids, from, to) };
};
R.pettycashbook = (p) => {
  const from = p.from || fyStart(p.to || today()), to = p.to || today();
  const reg = db.one("SELECT * FROM bank_accounts WHERE kind='petty_cash' LIMIT 1");
  const rows = ledgerRows([reg.gl_account_id], from, to);
  const cats = db.all(`SELECT a.name, SUM(p.amount) t FROM petty_cash_txns p JOIN accounts a ON a.id=p.account_id WHERE p.status='posted' AND p.type='disbursement' AND p.date BETWEEN ? AND ? GROUP BY a.name ORDER BY t DESC`, from, to);
  if (cats.length) { rows.push({ description: 'Expenditure by category', _type: 'section' }); for (const c of cats) rows.push({ description: c.name, credit: M(c.t) }); rows.push({ description: 'Total petty cash expenditure', credit: M(cats.reduce((s, c) => s + c.t, 0)), _type: 'total' }); }
  return { title: 'Petty Cash Book', subtitle: `${from} to ${to}`, columns: ledgerCols('Received', 'Paid'), rows };
};

R.sales = (p, ctx) => {
  const from = p.from || fyStart(p.to || today()), to = p.to || today();
  const where = ["i.status='posted'", 'i.date BETWEEN ? AND ?'], args = [from, to];
  if (p.channel) { where.push('i.channel=?'); args.push(p.channel); }
  if (p.customer_id) { where.push('i.customer_id=?'); args.push(p.customer_id); }
  if (p.title_id) { where.push('EXISTS (SELECT 1 FROM sales_lines sl WHERE sl.invoice_id=i.id AND sl.title_id=?)'); args.push(p.title_id); }
  if (p.department_id) { where.push('i.department_id=?'); args.push(p.department_id); }
  const inv = db.all(`SELECT i.*, c.name customer, (SELECT SUM(quantity) FROM sales_lines WHERE invoice_id=i.id) units FROM sales_invoices i JOIN customers c ON c.id=i.customer_id WHERE ${where.join(' AND ')} ORDER BY i.date, i.id`, ...args);
  const rows = []; const t = { units: 0, net: 0, tax: 0, total: 0, paid: 0 };
  for (const i of inv) { const net = i.subtotal - i.discount; rows.push({ date: i.date, ref: i.invoice_no, customer: i.customer, channel: i.channel, units: i.units, net: M(net), tax: M(i.tax), total: M(i.total), paid: M(i.amount_paid), balance: M(i.total - i.amount_paid) }); t.units += i.units; t.net += net; t.tax += i.tax; t.total += i.total; t.paid += i.amount_paid; }
  rows.push({ date: '', ref: 'TOTAL', customer: `${inv.length} invoices`, units: t.units, net: M(t.net), tax: M(t.tax), total: M(t.total), paid: M(t.paid), balance: M(t.total - t.paid), _type: 'grand' });
  const byCh = {}; for (const i of inv) byCh[i.channel] = (byCh[i.channel] || 0) + i.subtotal - i.discount;
  rows.push({ ref: 'By sales channel', _type: 'section' });
  for (const [k, v] of Object.entries(byCh).sort((a, b) => b[1] - a[1])) rows.push({ ref: '', customer: k, net: M(v), units: null });
  const byTitle = db.all(`SELECT COALESCE(t.title, l.description) title, SUM(l.quantity) units, SUM(l.line_total) net FROM sales_lines l JOIN sales_invoices i ON i.id=l.invoice_id LEFT JOIN titles t ON t.id=l.title_id WHERE ${where.join(' AND ')} GROUP BY 1 ORDER BY net DESC`, ...args);
  rows.push({ ref: 'By title / item', _type: 'section' });
  for (const b of byTitle) rows.push({ customer: b.title, units: b.units, net: M(b.net) });
  return { title: 'Sales Report', subtitle: `${from} to ${to}`, columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Invoice' }, { key: 'customer', label: 'Customer / item' }, { key: 'channel', label: 'Channel' }, { key: 'units', label: 'Units', type: 'number' }, moneyCol('net', 'Net sales'), moneyCol('tax', 'Tax'), moneyCol('total', 'Total'), moneyCol('paid', 'Paid'), moneyCol('balance', 'Balance')], rows };
};

R.expenses = (p, ctx) => {
  const from = p.from || fyStart(p.to || today()), to = p.to || today();
  const where = ["e.status='posted'", 'e.date BETWEEN ? AND ?'], args = [from, to];
  if (p.account_id) { where.push('e.account_id=?'); args.push(p.account_id); }
  if (p.department_id) { where.push('e.department_id=?'); args.push(p.department_id); }
  if (ctx.hidePayroll) where.push("(a.sensitivity IS NULL OR a.sensitivity<>'payroll')");
  const list = db.all(`SELECT e.*, a.code, a.name account, s.name supplier, d.name department FROM expenses e JOIN accounts a ON a.id=e.account_id LEFT JOIN suppliers s ON s.id=e.supplier_id LEFT JOIN departments d ON d.id=e.department_id WHERE ${where.join(' AND ')} ORDER BY a.code, e.date`, ...args);
  const rows = []; let cur = null, sub = 0, total = 0;
  for (const e of list) {
    if (e.account !== cur) { if (cur) rows.push({ description: `Total ${cur}`, amount: M(sub), _type: 'subtotal' }); cur = e.account; sub = 0; rows.push({ description: `${e.code} ${e.account}`, _type: 'section' }); }
    rows.push({ date: e.date, ref: e.ref, description: e.description, payee: e.supplier || e.beneficiary || '', department: e.department || '', method: e.payment_method.replace('_', ' '), amount: M(e.total) });
    sub += e.total; total += e.total;
  }
  if (cur) rows.push({ description: `Total ${cur}`, amount: M(sub), _type: 'subtotal' });
  rows.push({ description: 'TOTAL EXPENSES (recorded via Expenses module)', amount: M(total), _type: 'grand' });
  return { title: 'Expense Report', subtitle: `${from} to ${to}`, columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Ref' }, { key: 'description', label: 'Description' }, { key: 'payee', label: 'Supplier / beneficiary' }, { key: 'department', label: 'Department' }, { key: 'method', label: 'Paid by' }, moneyCol('amount', 'Amount')], rows,
    notes: ['Petty cash disbursements, payroll journals and automatic postings appear in the Profit and Loss Statement and General Ledger.'] };
};

function aging(items, asOf, nameKey) {
  const buckets = ['current', 'd30', 'd60', 'd90', 'd90p'];
  const by = new Map();
  for (const it of items) {
    const od = Math.max(0, daysBetween(it.due_date || it.date, asOf));
    const k = od === 0 ? 'current' : od <= 30 ? 'd30' : od <= 60 ? 'd60' : od <= 90 ? 'd90' : 'd90p';
    if (!by.has(it[nameKey])) by.set(it[nameKey], Object.fromEntries([...buckets, 'total'].map(b => [b, 0])));
    const r = by.get(it[nameKey]); r[k] += it.outstanding; r.total += it.outstanding;
  }
  const rows = []; const tot = Object.fromEntries([...buckets, 'total'].map(b => [b, 0]));
  for (const [name, r] of [...by.entries()].sort((a, b) => b[1].total - a[1].total)) { rows.push({ name, ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, M(v)])) }); for (const k in r) tot[k] += r[k]; }
  rows.push({ name: 'TOTAL', ...Object.fromEntries(Object.entries(tot).map(([k, v]) => [k, M(v)])), _type: 'grand' });
  return { rows, columns: [{ key: 'name', label: nameKey === 'customer' ? 'Customer' : 'Supplier' }, moneyCol('current', 'Current'), moneyCol('d30', '1–30 days'), moneyCol('d60', '31–60 days'), moneyCol('d90', '61–90 days'), moneyCol('d90p', 'Over 90 days'), moneyCol('total', 'Total')], tot };
}
R.ar = (p) => {
  const asOf = p.as_of || today();
  const items = db.all("SELECT i.*, c.name customer, i.total-i.amount_paid outstanding FROM sales_invoices i JOIN customers c ON c.id=i.customer_id WHERE i.status='posted' AND i.total>i.amount_paid AND i.date<=?", asOf);
  const a = aging(items, asOf, 'customer');
  const ledgerBal = ledger.accountBalance(ledger.acctId('ar'), asOf);
  const rows = [...a.rows, sec('Overdue invoices')];
  for (const i of items.filter(i => daysBetween(i.due_date || i.date, asOf) > 0).sort((x, y) => (x.due_date || '').localeCompare(y.due_date || ''))) rows.push({ name: `${i.invoice_no} · ${i.customer} · due ${i.due_date} (${daysBetween(i.due_date, asOf)} days)`, total: M(i.outstanding), _indent: 1 });
  return { title: 'Accounts Receivable Aging Report', subtitle: `As at ${asOf}`, columns: a.columns, rows, notes: [ledgerBal === a.tot.total ? 'Agrees to the Accounts Receivable control account ✓' : `Note: control account balance is ${M(ledgerBal)} (includes opening balances or manual entries not linked to invoices).`] };
};
R.ap = (p) => {
  const asOf = p.as_of || today();
  const { openBills } = require('./modules/expenses');
  const items = [];
  for (const s of db.all('SELECT * FROM suppliers')) for (const b of openBills(s.id, asOf)) items.push({ ...b, supplier: s.name });
  const a = aging(items, asOf, 'supplier');
  const ledgerBal = ledger.accountBalance(ledger.acctId('ap'), asOf);
  const rows = [...a.rows, sec('Bills due / overdue')];
  for (const b of items.sort((x, y) => (x.due_date || '').localeCompare(y.due_date || ''))) rows.push({ name: `${b.ref} · ${b.supplier} · ${b.description} · due ${b.due_date || '-'}`, total: M(b.outstanding), _indent: 1 });
  return { title: 'Accounts Payable Aging Report', subtitle: `As at ${asOf}`, columns: a.columns.map(c => c.key === 'name' ? { ...c, label: 'Supplier' } : c), rows, notes: [ledgerBal === a.tot.total ? 'Agrees to the Accounts Payable control account ✓' : `Note: control account balance is ${M(ledgerBal)} (includes opening balances or manual entries).`] };
};

R.inventory = (p) => {
  const asOf = p.as_of || today();
  const rows = []; let tq = 0, tv = 0;
  for (const t of db.all('SELECT * FROM titles ORDER BY title')) {
    const r = db.one('SELECT COALESCE(SUM(qty),0) q, COALESCE(SUM(total_cost),0) v FROM inventory_movements WHERE title_id=? AND date<=?', t.id, asOf);
    if (!r.q && !r.v) continue;
    rows.push({ name: t.title, isbn: t.isbn, edition: t.edition, qty: r.q, unit: r.q ? M(Math.round(r.v / r.q)) : 0, list: M(t.list_price), value: M(r.v), retail: M(r.q * t.list_price) });
    tq += r.q; tv += r.v;
  }
  rows.push({ name: 'TOTAL', qty: tq, value: M(tv), retail: M(rows.reduce((s, r) => s + Math.round(r.retail * 100), 0)), _type: 'grand' });
  const gl = ledger.accountBalance(ledger.acctId('inventory'), asOf);
  return { title: 'Inventory Valuation Report', subtitle: `As at ${asOf} · Weighted average cost`, columns: [{ key: 'name', label: 'Title' }, { key: 'isbn', label: 'ISBN' }, { key: 'edition', label: 'Edition' }, { key: 'qty', label: 'Qty on hand', type: 'number' }, moneyCol('unit', 'Avg unit cost'), moneyCol('value', 'Stock value (cost)'), moneyCol('list', 'List price'), moneyCol('retail', 'Retail value')], rows,
    notes: [gl === tv ? 'Agrees to the Book Inventory ledger account ✓' : `Book Inventory ledger balance: ${M(gl)} (difference ${M(gl - tv)})`] };
};

R.cogs = (p) => {
  const from = p.from || fyStart(p.to || today()), to = p.to || today();
  const rows = []; const T = { open: 0, rec: 0, sold: 0, comp: 0, dmg: 0, adj: 0, close: 0, units: 0 };
  for (const t of db.all('SELECT * FROM titles ORDER BY title')) {
    const o = db.one('SELECT COALESCE(SUM(total_cost),0) v FROM inventory_movements WHERE title_id=? AND date<?', t.id, from).v;
    const mv = db.all('SELECT type, source_type, SUM(total_cost) v, SUM(qty) q FROM inventory_movements WHERE title_id=? AND date BETWEEN ? AND ? GROUP BY type, source_type', t.id, from, to);
    const sum = (f) => mv.filter(f).reduce((s, m) => s + m.v, 0);
    const rec = sum(m => m.type === 'receipt' || m.type === 'opening' || (m.type === 'reversal' && m.source_type === 'print_run'));
    const sold = -sum(m => m.type === 'sale' || (m.type === 'reversal' && m.source_type === 'sales_invoice'));
    const units = -mv.filter(m => m.type === 'sale' || (m.type === 'reversal' && m.source_type === 'sales_invoice')).reduce((s, m) => s + m.q, 0);
    const comp = -sum(m => m.type === 'complimentary'), dmg = -sum(m => m.type === 'damaged');
    const close = o + mv.reduce((s, m) => s + m.v, 0);
    const adj = close - (o + rec - sold - comp - dmg);
    if (!o && !mv.length) continue;
    rows.push({ name: t.title, open: M(o), rec: M(rec), sold: M(sold), units, comp: M(comp), dmg: M(dmg), adj: M(adj), close: M(close) });
    T.open += o; T.rec += rec; T.sold += sold; T.comp += comp; T.dmg += dmg; T.adj += adj; T.close += close; T.units += units;
  }
  rows.push({ name: 'TOTAL', ...Object.fromEntries(Object.entries(T).map(([k, v]) => [k, k === 'units' ? v : M(v)])), _type: 'grand' });
  const glCogs = ledger.balances({ from, to, excludeClosing: true }).get(ledger.acctId('cogs'));
  return { title: 'Cost of Goods Sold Report', subtitle: `${from} to ${to}`, columns: [{ key: 'name', label: 'Title' }, moneyCol('open', 'Opening stock'), moneyCol('rec', 'Printed / received'), { key: 'units', label: 'Units sold', type: 'number' }, moneyCol('sold', 'Cost of books sold'), moneyCol('comp', 'Complimentary'), moneyCol('dmg', 'Damaged'), moneyCol('adj', 'Other adj.'), moneyCol('close', 'Closing stock')], rows,
    notes: [`Cost of Books Sold per general ledger: ${M(glCogs ? glCogs.debit - glCogs.credit : 0)}`, 'Formula: Opening stock + Purchases/printing − Closing stock = Cost of stock used.'] };
};

R.royalty = (p) => {
  const from = p.from || fyStart(p.to || today()), to = p.to || today();
  const { authorPayable } = require('./modules/royalties');
  const rows = []; const T = { units: 0, accr: 0, rec: 0, paid: 0, close: 0 };
  for (const a of db.all('SELECT * FROM authors ORDER BY name')) {
    const acc = db.all('SELECT ra.*, t.title FROM royalty_accruals ra JOIN royalty_runs r ON r.id=ra.run_id JOIN titles t ON t.id=ra.title_id WHERE ra.author_id=? AND r.date BETWEEN ? AND ?', a.id, from, to);
    const paid = db.one("SELECT COALESCE(SUM(gross),0) g FROM royalty_payments WHERE author_id=? AND kind='payment' AND status='posted' AND date BETWEEN ? AND ?", a.id, from, to).g;
    const close = authorPayable(a.id, to);
    if (!acc.length && !paid && !close) continue;
    rows.push({ name: a.name, _type: 'section' });
    for (const x of acc) rows.push({ name: x.title, units: x.units, accr: M(x.royalty), rec: M(x.advance_recouped), _indent: 1 });
    const s = { units: acc.reduce((q, x) => q + x.units, 0), accr: acc.reduce((q, x) => q + x.royalty, 0), rec: acc.reduce((q, x) => q + x.advance_recouped, 0) };
    rows.push({ name: `Total ${a.name}`, units: s.units, accr: M(s.accr), rec: M(s.rec), paid: M(paid), close: M(close), _type: 'subtotal' });
    T.units += s.units; T.accr += s.accr; T.rec += s.rec; T.paid += paid; T.close += close;
  }
  rows.push({ name: 'TOTAL', units: T.units, accr: M(T.accr), rec: M(T.rec), paid: M(T.paid), close: M(T.close), _type: 'grand' });
  return { title: 'Author Royalty Report', subtitle: `${from} to ${to}`, columns: [{ key: 'name', label: 'Author / title' }, { key: 'units', label: 'Units', type: 'number' }, moneyCol('accr', 'Royalty earned'), moneyCol('rec', 'Advance recouped'), moneyCol('paid', 'Paid (gross)'), moneyCol('close', 'Payable at period end')], rows };
};

function budgetActual(budgetId, from, to, ctx) {
  const b = db.one('SELECT * FROM budgets WHERE id=?', budgetId); if (!b) throw bad('Budget not found');
  const months = monthsBetween(from, to);
  const lines = db.all(`SELECT bl.account_id, SUM(bl.amount) amt FROM budget_lines bl WHERE bl.budget_id=? AND bl.month IN (${months.map(() => '?').join(',')}) GROUP BY bl.account_id`, b.id, ...months);
  const bmap = new Map(lines.map(l => [l.account_id, l.amt]));
  const bal = ledger.balances({ from: months[0] + '-01', to: endOfMonth(months[months.length - 1]), excludeClosing: true });
  const rows = []; const tot = {};
  for (const [t, label] of PL_GROUPS) {
    const accs = accounts().filter(a => a.type === t && !a.is_header && (bmap.has(a.id) || bal.has(a.id)));
    if (!accs.length) continue;
    rows.push(sec(label)); let tb = 0, ta = 0;
    for (const a of accs) {
      if (ctx && ctx.hidePayroll && a.sensitivity === 'payroll') continue;
      const x = bal.get(a.id); const act = x ? (creditNature(t) ? x.credit - x.debit : x.debit - x.credit) : 0; const bud = bmap.get(a.id) || 0;
      const fav = creditNature(t) ? act - bud : bud - act;
      rows.push({ name: `${a.code} ${a.name}`, budget: M(bud), actual: M(act), variance: M(fav), pct: bud ? (act - bud) / Math.abs(bud) * 100 : null, status: fav >= 0 ? 'Favourable' : 'Adverse', _indent: 1 });
      tb += bud; ta += act;
    }
    tot[t] = { b: tb, a: ta };
    const fav = creditNature(t) ? ta - tb : tb - ta;
    rows.push({ name: `Total ${label}`, budget: M(tb), actual: M(ta), variance: M(fav), pct: tb ? (ta - tb) / Math.abs(tb) * 100 : null, status: fav >= 0 ? 'Favourable' : 'Adverse', _type: 'total' });
  }
  const g = (k, w) => (tot[k] ? tot[k][w] : 0);
  const netB = g('revenue', 'b') - g('cost_of_sales', 'b') - g('expense', 'b') + g('other_income', 'b') - g('other_expense', 'b');
  const netA = g('revenue', 'a') - g('cost_of_sales', 'a') - g('expense', 'a') + g('other_income', 'a') - g('other_expense', 'a');
  rows.push({ name: 'NET PROFIT', budget: M(netB), actual: M(netA), variance: M(netA - netB), pct: netB ? (netA - netB) / Math.abs(netB) * 100 : null, status: netA >= netB ? 'Favourable' : 'Adverse', _type: 'grand' });
  return { budget: b, rows, netB, netA, tot };
}
R.bva = (p, ctx) => {
  const budgetId = p.budget_id || (db.one("SELECT id FROM budgets WHERE status='approved' ORDER BY id DESC LIMIT 1") || db.one('SELECT id FROM budgets ORDER BY id DESC LIMIT 1') || {}).id;
  if (!budgetId) throw bad('No budget exists yet. Create one under Budgets & Projections.');
  const from = p.from || fyStart(p.to || today()), to = p.to || today();
  const r = budgetActual(budgetId, from, to, ctx);
  return { title: 'Budget versus Actual Report', subtitle: `${r.budget.name} (${r.budget.scenario}) · ${from.slice(0, 7)} to ${to.slice(0, 7)}`, columns: [{ key: 'name', label: 'Account' }, moneyCol('budget', 'Budget'), moneyCol('actual', 'Actual'), moneyCol('variance', 'Variance (fav/(adv))'), { key: 'pct', label: 'Var %', type: 'pct' }, { key: 'status', label: 'Status' }], rows: r.rows };
};

function multiPL(periods, ctx) {
  const pls = periods.map(pr => plCompute(pr.from, pr.to, { hidePayroll: ctx.hidePayroll }));
  const rows = [];
  const line = (name, fn, type) => { const r = { name, _type: type }; periods.forEach((pr, i) => { r['p' + i] = M(fn(pls[i])); }); rows.push(r); };
  for (const [t, label] of PL_GROUPS) {
    const names = [...new Set(pls.flatMap(pl => pl.groups[t].map(x => x.name)))];
    if (!names.length) continue;
    rows.push(sec(label));
    for (const n of names) line(n, pl => (pl.groups[t].find(x => x.name === n) || {}).amount || 0, undefined), rows[rows.length - 1]._indent = 1;
    line(`Total ${label}`, pl => pl.totals[t], 'total');
    if (t === 'cost_of_sales') line('GROSS PROFIT', pl => pl.gross, 'grand');
    if (t === 'expense') line('OPERATING PROFIT', pl => pl.operating, 'grand');
  }
  line('NET PROFIT / (LOSS)', pl => pl.net, 'grand');
  rows.push(sec('Key indicators'));
  const r1 = { name: 'Gross margin %', _indent: 1 }, r2 = { name: 'Net margin %', _indent: 1 };
  pls.forEach((pl, i) => { r1['p' + i] = pl.totals.revenue ? pl.gross / pl.totals.revenue * 100 : 0; r2['p' + i] = pl.totals.revenue ? pl.net / pl.totals.revenue * 100 : 0; });
  rows.push(r1, r2);
  rows.push({ name: 'Cash and bank at period end', ...Object.fromEntries(periods.map((pr, i) => ['p' + i, M(cashBalance(pr.to))])), _indent: 1 });
  rows.push({ name: 'Receivables at period end', ...Object.fromEntries(periods.map((pr, i) => ['p' + i, M(ledger.accountBalance(ledger.acctId('ar'), pr.to))])), _indent: 1 });
  rows.push({ name: 'Payables at period end', ...Object.fromEntries(periods.map((pr, i) => ['p' + i, M(ledger.accountBalance(ledger.acctId('ap'), pr.to))])), _indent: 1 });
  const cols = [{ key: 'name', label: 'GHS' }, ...periods.map((pr, i) => ({ key: 'p' + i, label: pr.label, type: 'money' }))];
  // Indicator rows hold percentages; mark so renderers format correctly.
  r1._pct = r2._pct = true;
  return { columns: cols, rows };
}
R.monthly = (p, ctx) => {
  const m = (p.month || today().slice(0, 7)).slice(0, 7);
  const [y, mo] = m.split('-').map(Number);
  const prev = `${mo === 1 ? y - 1 : y}-${String(mo === 1 ? 12 : mo - 1).padStart(2, '0')}`;
  const ly = `${y - 1}-${String(mo).padStart(2, '0')}`;
  const periods = [{ label: m, from: m + '-01', to: endOfMonth(m) }, { label: `Prev (${prev})`, from: prev + '-01', to: endOfMonth(prev) }, { label: `Last year (${ly})`, from: ly + '-01', to: endOfMonth(ly) }, { label: 'Year to date', from: fyStart(m + '-01'), to: endOfMonth(m) }];
  return { title: 'Monthly Financial Summary', subtitle: `Month: ${m}`, ...multiPL(periods, ctx) };
};
R.quarterly = (p, ctx) => {
  const y = Number(p.year || today().slice(0, 4)); const q = Number(p.quarter || Math.floor((Number(today().slice(5, 7)) - 1) / 3) + 1);
  const months = [0, 1, 2].map(i => `${y}-${String((q - 1) * 3 + 1 + i).padStart(2, '0')}`);
  const periods = [...months.map(m => ({ label: m, from: m + '-01', to: endOfMonth(m) })), { label: `Q${q} ${y}`, from: months[0] + '-01', to: endOfMonth(months[2]) }];
  return { title: 'Quarterly Financial Summary', subtitle: `Quarter ${q}, ${y}`, ...multiPL(periods, ctx) };
};
R.annual = (p, ctx) => {
  const y = Number(p.year || today().slice(0, 4));
  const periods = [1, 2, 3, 4].map(q => ({ label: `Q${q}`, from: `${y}-${String((q - 1) * 3 + 1).padStart(2, '0')}-01`, to: endOfMonth(`${y}-${String(q * 3).padStart(2, '0')}`) }));
  periods.push({ label: `Year ${y}`, from: `${y}-01-01`, to: `${y}-12-31` }, { label: `Year ${y - 1}`, from: `${y - 1}-01-01`, to: `${y - 1}-12-31` });
  return { title: 'Annual Financial Summary', subtitle: `Calendar year ${y}`, ...multiPL(periods, ctx) };
};

R.performance = (p) => {
  const from = p.from || fyStart(p.to || today()), to = p.to || today();
  const rows = [sec('Profitability by book title')];
  const titles = db.all(`SELECT t.id, t.title, SUM(l.quantity) units, SUM(l.line_total) rev, SUM(l.quantity*l.unit_cost) cogs FROM sales_lines l JOIN sales_invoices i ON i.id=l.invoice_id JOIN titles t ON t.id=l.title_id WHERE i.status='posted' AND i.date BETWEEN ? AND ? GROUP BY t.id ORDER BY rev DESC`, from, to);
  const roy = ledger.acctId('royalty_expense'), comp = ledger.acctId('complimentary'), wo = ledger.acctId('inventory_writeoff');
  const tagged = (acc, tid) => db.one('SELECT COALESCE(SUM(l.debit-l.credit),0) v FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id WHERE l.account_id=? AND l.title_id=? AND e.date BETWEEN ? AND ?', acc, tid, from, to).v;
  const T = { units: 0, rev: 0, cogs: 0, roy: 0, other: 0, contrib: 0 };
  for (const t of titles) {
    const r = tagged(roy, t.id), o = tagged(comp, t.id) + tagged(wo, t.id);
    const contrib = t.rev - t.cogs - r - o;
    rows.push({ name: t.title, units: t.units, revenue: M(t.rev), cogs: M(t.cogs), royalties: M(r), other: M(o), contribution: M(contrib), margin: t.rev ? contrib / t.rev * 100 : 0, _indent: 1 });
    T.units += t.units; T.rev += t.rev; T.cogs += t.cogs; T.roy += r; T.other += o; T.contrib += contrib;
  }
  rows.push({ name: 'Total titles', units: T.units, revenue: M(T.rev), cogs: M(T.cogs), royalties: M(T.roy), other: M(T.other), contribution: M(T.contrib), margin: T.rev ? T.contrib / T.rev * 100 : 0, _type: 'total' });
  rows.push(sec('Profitability by sales channel'));
  for (const c of db.all(`SELECT i.channel, SUM(l.line_total) rev, SUM(l.quantity*l.unit_cost) cogs, SUM(l.quantity) units FROM sales_lines l JOIN sales_invoices i ON i.id=l.invoice_id WHERE i.status='posted' AND i.date BETWEEN ? AND ? GROUP BY i.channel ORDER BY rev DESC`, from, to))
    rows.push({ name: c.channel, units: c.units, revenue: M(c.rev), cogs: M(c.cogs), contribution: M(c.rev - c.cogs), margin: c.rev ? (c.rev - c.cogs) / c.rev * 100 : 0, _indent: 1 });
  rows.push(sec('Results by department'));
  for (const d of db.all('SELECT * FROM departments ORDER BY name')) {
    const pl = plCompute(from, to, { department_id: d.id });
    if (!pl.totals.revenue && !pl.totals.expense && !pl.totals.cost_of_sales) continue;
    rows.push({ name: d.name, revenue: M(pl.totals.revenue), cogs: M(pl.totals.cost_of_sales), other: M(pl.totals.expense), contribution: M(pl.net), margin: pl.totals.revenue ? pl.net / pl.totals.revenue * 100 : null, _indent: 1 });
  }
  const pl = plCompute(from, to);
  rows.push(sec('Company'));
  rows.push({ name: 'Total revenue', revenue: M(pl.totals.revenue), _indent: 1 }, { name: 'Gross profit', contribution: M(pl.gross), margin: pl.totals.revenue ? pl.gross / pl.totals.revenue * 100 : 0, _indent: 1 }, { name: 'Net profit', contribution: M(pl.net), margin: pl.totals.revenue ? pl.net / pl.totals.revenue * 100 : 0, _type: 'grand' });
  return { title: 'Financial Performance and Profitability Report', subtitle: `${from} to ${to}`, columns: [{ key: 'name', label: 'Segment' }, { key: 'units', label: 'Units', type: 'number' }, moneyCol('revenue', 'Net revenue'), moneyCol('cogs', 'Cost of sales'), moneyCol('royalties', 'Royalties'), moneyCol('other', 'Other costs'), moneyCol('contribution', 'Contribution / profit'), { key: 'margin', label: 'Margin %', type: 'pct' }], rows,
    notes: ['Title contribution = net sales − cost of books sold − royalties − complimentary/damaged copies of that title. Department results use the department tag on transactions.'] };
};

// Catalogue: id → {name, group, scopes required, params}
const CATALOGUE = [
  { id: 'pl', name: 'Profit and Loss Statement', group: 'Financial statements', scopes: ['company_revenue', 'company_expenses', 'profitability'], params: ['from', 'to', 'department_id', 'title_id', 'compare'] },
  { id: 'bs', name: 'Balance Sheet', group: 'Financial statements', scopes: ['profitability', 'bank_balances', 'cash_balances'], params: ['as_of'] },
  { id: 'cf', name: 'Cash Flow Statement', group: 'Financial statements', scopes: ['profitability', 'bank_balances', 'cash_balances'], params: ['from', 'to'] },
  { id: 'tb', name: 'Trial Balance', group: 'Accounting records', scopes: ['company_revenue', 'company_expenses', 'bank_balances', 'cash_balances'], params: ['as_of'] },
  { id: 'gl', name: 'General Ledger', group: 'Accounting records', scopes: ['company_revenue', 'company_expenses'], params: ['from', 'to', 'account_id'] },
  { id: 'cashbook', name: 'Cash Book', group: 'Accounting records', scopes: ['cash_balances'], params: ['from', 'to'] },
  { id: 'bankbook', name: 'Bank Book', group: 'Accounting records', scopes: ['bank_balances'], params: ['from', 'to', 'register_id'] },
  { id: 'pettycashbook', name: 'Petty Cash Book', group: 'Accounting records', scopes: ['cash_balances'], params: ['from', 'to'] },
  { id: 'sales', name: 'Sales Report', group: 'Operations', scopes: ['company_revenue'], params: ['from', 'to', 'channel', 'customer_id', 'title_id', 'department_id'] },
  { id: 'expenses', name: 'Expense Report', group: 'Operations', scopes: ['company_expenses'], params: ['from', 'to', 'account_id', 'department_id'] },
  { id: 'ar', name: 'Accounts Receivable Report', group: 'Operations', scopes: ['company_revenue'], params: ['as_of'] },
  { id: 'ap', name: 'Accounts Payable Report', group: 'Operations', scopes: ['supplier_payments'], params: ['as_of'] },
  { id: 'inventory', name: 'Inventory Valuation Report', group: 'Publishing', scopes: ['profitability'], params: ['as_of'] },
  { id: 'cogs', name: 'Cost of Goods Sold Report', group: 'Publishing', scopes: ['profitability'], params: ['from', 'to'] },
  { id: 'royalty', name: 'Author Royalty Report', group: 'Publishing', scopes: ['royalty_agreements'], params: ['from', 'to'] },
  { id: 'bva', name: 'Budget versus Actual Report', group: 'Management', scopes: ['budgets', 'company_revenue', 'company_expenses'], params: ['budget_id', 'from', 'to'] },
  { id: 'monthly', name: 'Monthly Financial Summary', group: 'Management', scopes: ['management_reports', 'profitability'], params: ['month'] },
  { id: 'quarterly', name: 'Quarterly Financial Summary', group: 'Management', scopes: ['management_reports', 'profitability'], params: ['year', 'quarter'] },
  { id: 'annual', name: 'Annual Financial Summary', group: 'Management', scopes: ['management_reports', 'profitability'], params: ['year'] },
  { id: 'performance', name: 'Financial Performance and Profitability Report', group: 'Management', scopes: ['management_reports', 'profitability'], params: ['from', 'to'] },
];

module.exports = { R, CATALOGUE, plCompute, bsCompute, cashBalance, budgetActual, fyStart };
