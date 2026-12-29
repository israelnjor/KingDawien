'use strict';
// Reports API & exports, executive dashboard, management insights, budgets & projections.
const db = require('../db');
const audit = require('../audit');
const perms = require('../permissions');
const ledger = require('../ledger');
const rep = require('../reports');
const exp = require('../export');
const { visibleAccount } = require('./accounts');
const { bad, forbidden, notFound, str, int, date, toMinor, fromMinor, oneOf, today, addDays, monthsBetween, endOfMonth, daysBetween } = require('../util');

const M = fromMinor;

function reportCtx(ctx) { return { hidePayroll: !perms.hasScope(ctx, 'payroll'), accountVisible: (a) => a && visibleAccount(ctx, a) }; }
function runReport(ctx, id, params) {
  const def = rep.CATALOGUE.find(r => r.id === id); if (!def) throw notFound('Report');
  perms.require(ctx, 'reports', 'view');
  const missing = def.scopes.filter(s => !perms.hasScope(ctx, s));
  if (missing.length) throw forbidden(`This report contains restricted information (${missing.map(s => perms.SCOPES[s]).join(', ')})`);
  for (const k of ['from', 'to', 'as_of']) if (params[k]) date(params[k], k);
  return rep.R[id](params, reportCtx(ctx));
}

module.exports = (api) => {
  // ---- Reports ----
  api.get('/api/reports', { perm: ['reports', 'view'] }, (ctx) => rep.CATALOGUE.map(r => ({ ...r, allowed: r.scopes.every(s => perms.hasScope(ctx, s)) })));
  api.get('/api/reports/:id', { perm: ['reports', 'view'] }, (ctx) => {
    const r = runReport(ctx, ctx.params.id, ctx.query);
    audit.log(ctx, 'report.view', 'report', ctx.params.id, `Viewed ${r.title} (${r.subtitle})`);
    return r;
  });
  api.get('/api/reports/:id/export', { perm: ['reports', 'export'] }, (ctx) => {
    const fmt = oneOf(ctx.query.format, 'format', ['pdf', 'xlsx', 'csv']);
    if (fmt === 'pdf' && !perms.can(ctx, 'reports', 'print') && !perms.can(ctx, 'reports', 'export')) throw forbidden();
    const r = runReport(ctx, ctx.params.id, ctx.query);
    const meta = { company: db.getSetting('company.name'), generated: new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC', user: ctx.user.full_name };
    const name = `${r.title.replace(/[^\w]+/g, '_')}_${(ctx.query.to || ctx.query.as_of || ctx.query.month || today()).replace(/-/g, '')}.${fmt}`;
    audit.log(ctx, 'report.export', 'report', ctx.params.id, `Exported ${r.title} as ${fmt.toUpperCase()} (${r.subtitle})`);
    if (fmt === 'csv') return { __file: { name, mime: 'text/csv; charset=utf-8', buffer: exp.toCSV(r) } };
    if (fmt === 'xlsx') return { __file: { name, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: exp.toXLSX(r) } };
    return { __file: { name, mime: 'application/pdf', buffer: exp.toPDF(r, meta), inline: ctx.query.inline === '1' } };
  });
  // Export any on-screen list (sales, expenses...) the user can already see.
  api.post('/api/export-table', (ctx) => {
    const b = ctx.body; const module = String(b.module || '');
    if (!perms.MODULES[module]) throw bad('Unknown module');
    perms.require(ctx, module, 'export');
    const fmt = oneOf(b.format, 'format', ['pdf', 'xlsx', 'csv']);
    const r = { title: str(b.title, 'Title'), subtitle: b.subtitle || '', columns: (b.columns || []).slice(0, 20), rows: (b.rows || []).slice(0, 20000) };
    audit.log(ctx, 'list.export', module, null, `Exported ${r.title} list as ${fmt.toUpperCase()} (${r.rows.length} rows)`);
    const name = `${r.title.replace(/[^\w]+/g, '_')}.${fmt}`;
    if (fmt === 'csv') return { __file: { name, mime: 'text/csv', buffer: exp.toCSV(r) } };
    if (fmt === 'xlsx') return { __file: { name, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: exp.toXLSX(r) } };
    return { __file: { name, mime: 'application/pdf', buffer: exp.toPDF(r, { company: db.getSetting('company.name'), generated: new Date().toISOString().slice(0, 16), user: ctx.user.full_name }) } };
  });

  // ---- Dashboard ----
  api.get('/api/dashboard', { perm: ['dashboard', 'view'] }, (ctx) => {
    const to = ctx.query.to || today();
    const from = ctx.query.from || rep.fyStart(to);
    const has = (s) => perms.hasScope(ctx, s);
    const pl = rep.plCompute(from, to);
    const out = { from, to, kpis: {}, charts: {}, lists: {} };
    const K = out.kpis;
    if (has('company_revenue')) K.revenue = M(pl.totals.revenue);
    if (has('company_expenses')) K.expenses = M(pl.totals.cost_of_sales + pl.totals.expense + pl.totals.other_expense);
    if (has('profitability')) { K.gross_profit = M(pl.gross); K.net_profit = M(pl.net); K.gross_margin = pl.totals.revenue ? pl.gross / pl.totals.revenue * 100 : 0; K.net_margin = pl.totals.revenue ? pl.net / pl.totals.revenue * 100 : 0; }
    const regs = db.all('SELECT * FROM bank_accounts WHERE is_active=1');
    if (has('cash_balances')) {
      K.cash_on_hand = M(regs.filter(r => r.kind === 'cash').reduce((s, r) => s + ledger.accountBalance(r.gl_account_id, to), 0));
      K.petty_cash = M(regs.filter(r => r.kind === 'petty_cash').reduce((s, r) => s + ledger.accountBalance(r.gl_account_id, to), 0));
    }
    if (has('bank_balances')) {
      out.lists.banks = regs.filter(r => ['bank', 'mobile_money'].includes(r.kind)).map(r => ({ name: r.name, bank: r.bank_name, balance: M(ledger.accountBalance(r.gl_account_id, to)) }));
      K.bank_total = out.lists.banks.reduce((s, b) => s + b.balance, 0);
    }
    if (has('company_revenue')) { K.receivables = M(ledger.accountBalance(ledger.acctId('ar'), to)); K.overdue_receivables = M(db.one("SELECT COALESCE(SUM(total-amount_paid),0) v FROM sales_invoices WHERE status='posted' AND total>amount_paid AND due_date<?", to).v); }
    if (has('supplier_payments')) { K.payables = M(ledger.accountBalance(ledger.acctId('ap'), to)); K.royalties_payable = M(ledger.accountBalance(ledger.acctId('royalties_payable'), to)); }
    // Monthly trends (12 months to 'to').
    const months = monthsBetween(addDays(to.slice(0, 7) + '-01', -335), to);
    const monthly = months.map(m => { const p = rep.plCompute(m + '-01', endOfMonth(m)); return { month: m, revenue: p.totals.revenue, expenses: p.totals.cost_of_sales + p.totals.expense + p.totals.other_expense, net: p.net }; });
    if (has('company_revenue')) out.charts.sales = monthly.map(x => ({ month: x.month, value: M(x.revenue) }));
    if (has('company_expenses')) out.charts.expenses = monthly.map(x => ({ month: x.month, value: M(x.expenses) }));
    if (has('profitability')) out.charts.profit = monthly.map(x => ({ month: x.month, value: M(x.net) }));
    if (has('budgets') && has('company_revenue')) {
      const b = db.one("SELECT * FROM budgets WHERE status='approved' AND kind='budget' ORDER BY id DESC LIMIT 1");
      if (b) {
        const lines = db.all('SELECT bl.month, a.type, SUM(bl.amount) amt FROM budget_lines bl JOIN accounts a ON a.id=bl.account_id WHERE bl.budget_id=? GROUP BY bl.month, a.type', b.id);
        out.charts.budget = { name: b.name, rows: months.map(m => {
          const bm = lines.filter(l => l.month === m);
          const br = bm.filter(l => ['revenue', 'other_income'].includes(l.type)).reduce((s, l) => s + l.amt, 0);
          const be = bm.filter(l => ['cost_of_sales', 'expense', 'other_expense'].includes(l.type)).reduce((s, l) => s + l.amt, 0);
          const a = monthly.find(x => x.month === m);
          return { month: m, budget_revenue: M(br), actual_revenue: M(a.revenue), budget_expenses: M(be), actual_expenses: M(a.expenses) };
        }) };
      }
    }
    if (has('company_expenses')) {
      out.charts.expense_mix = pl.groups.expense.concat(pl.groups.cost_of_sales).filter(x => has('payroll') || !(db.one('SELECT sensitivity FROM accounts WHERE id=?', x.id) || {}).sensitivity)
        .sort((a, b) => b.amount - a.amount).slice(0, 8).map(x => ({ label: x.name, value: M(x.amount) }));
    }
    if (has('company_revenue')) {
      out.lists.top_titles = db.all(`SELECT t.title, SUM(l.quantity) units, SUM(l.line_total) rev FROM sales_lines l JOIN sales_invoices i ON i.id=l.invoice_id JOIN titles t ON t.id=l.title_id WHERE i.status='posted' AND i.date BETWEEN ? AND ? GROUP BY t.id ORDER BY rev DESC LIMIT 6`, from, to).map(r => ({ ...r, rev: M(r.rev) }));
      out.charts.channels = db.all(`SELECT i.channel label, SUM(i.subtotal-i.discount) v FROM sales_invoices i WHERE i.status='posted' AND i.date BETWEEN ? AND ? GROUP BY i.channel ORDER BY v DESC`, from, to).map(r => ({ label: r.label, value: M(r.v) }));
    }
    // Personal figures available to everyone with sales access.
    if (perms.can(ctx, 'sales', 'view')) {
      const mine = db.one(`SELECT COUNT(*) n, COALESCE(SUM(total),0) v FROM sales_invoices WHERE created_by=? AND status='posted' AND date BETWEEN ? AND ?`, ctx.user.id, to.slice(0, 7) + '-01', to);
      const todayS = db.one(`SELECT COUNT(*) n, COALESCE(SUM(total),0) v FROM sales_invoices WHERE created_by=? AND status='posted' AND date=?`, ctx.user.id, to);
      K.my_sales_month = M(mine.v); K.my_invoices_month = mine.n; K.my_sales_today = M(todayS.v);
    }
    out.lists.low_stock = perms.can(ctx, 'inventory', 'view') ? db.all('SELECT title, qty_on_hand, reorder_level FROM titles WHERE is_active=1 AND qty_on_hand<=reorder_level ORDER BY qty_on_hand LIMIT 8') : [];
    out.pending = require('../workflow').pendingList(ctx).length;
    out.recent = perms.can(ctx, 'journal', 'view') ? db.all('SELECT ref, date, description, total_minor, source_type FROM journal_entries ORDER BY id DESC LIMIT 8').map(e => ({ ...e, total: has('company_revenue') ? M(e.total_minor) : null, total_minor: undefined })) : [];
    return out;
  });

  // ---- Management insights (plain-language) ----
  api.get('/api/insights', { perm: ['insights', 'view'], scope: 'management_reports' }, (ctx) => {
    const to = ctx.query.to || today();
    const out = [];
    const fmt = (v) => 'GHS ' + M(v).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const pc = (a, b) => b ? ((a - b) / Math.abs(b) * 100) : null;
    // 1. Revenue trend: last complete month vs previous, and vs 3-month average.
    const curM = to.slice(0, 7);
    const ms = monthsBetween(addDays(curM + '-01', -120), curM);
    const last = ms[ms.length - 2], prev = ms[ms.length - 3];
    const rv = (m) => rep.plCompute(m + '-01', endOfMonth(m)).totals.revenue;
    const rl = rv(last), rp = rv(prev), avg3 = (rv(ms[ms.length - 2]) + rv(ms[ms.length - 3]) + rv(ms[ms.length - 4])) / 3;
    const ch = pc(rl, rp);
    out.push({ key: 'revenue_trend', title: 'Is monthly revenue increasing or declining?', status: ch === null ? 'info' : ch >= 5 ? 'good' : ch <= -5 ? 'bad' : 'neutral',
      text: ch === null ? `Revenue for ${last} was ${fmt(rl)}. There is not enough history to compare yet.` : `Revenue for ${last} was ${fmt(rl)}, ${ch >= 0 ? 'up' : 'down'} ${Math.abs(ch).toFixed(1)}% on ${prev} (${fmt(rp)}). The three-month average is ${fmt(avg3)}, so ${rl >= avg3 ? 'sales are running above' : 'sales are running below'} the recent trend.`,
      series: ms.slice(0, -1).map(m => ({ month: m, value: M(rv(m)) })) });
    // 2 & 3. Top titles by revenue and by profitability (year to date).
    const from = rep.fyStart(to);
    const titles = db.all(`SELECT t.id, t.title, SUM(l.quantity) units, SUM(l.line_total) rev, SUM(l.quantity*l.unit_cost) cogs FROM sales_lines l JOIN sales_invoices i ON i.id=l.invoice_id JOIN titles t ON t.id=l.title_id WHERE i.status='posted' AND i.date BETWEEN ? AND ? GROUP BY t.id`, from, to);
    const roy = ledger.acctId('royalty_expense');
    for (const t of titles) { t.roy = db.one('SELECT COALESCE(SUM(l.debit-l.credit),0) v FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id WHERE l.account_id=? AND l.title_id=? AND e.date BETWEEN ? AND ?', roy, t.id, from, to).v; t.profit = t.rev - t.cogs - t.roy; t.margin = t.rev ? t.profit / t.rev * 100 : 0; }
    const byRev = [...titles].sort((a, b) => b.rev - a.rev), byProfit = [...titles].sort((a, b) => b.profit - a.profit);
    const totalRev = titles.reduce((s, t) => s + t.rev, 0);
    if (titles.length) {
      out.push({ key: 'top_titles', title: 'Which book titles generate the highest revenue?', status: 'info',
        text: `This financial year, "${byRev[0].title}" leads with ${fmt(byRev[0].rev)} (${(byRev[0].rev / totalRev * 100).toFixed(0)}% of book sales, ${byRev[0].units} copies).${byRev[1] ? ` It is followed by "${byRev[1].title}" (${fmt(byRev[1].rev)})${byRev[2] ? ` and "${byRev[2].title}" (${fmt(byRev[2].rev)})` : ''}.` : ''}`,
        bars: byRev.slice(0, 6).map(t => ({ label: t.title, value: M(t.rev) })) });
      const worst = byProfit[byProfit.length - 1];
      out.push({ key: 'profitable_titles', title: 'Which publications are most profitable?', status: worst.margin < 10 ? 'warn' : 'good',
        text: `After printing cost and royalties, "${byProfit[0].title}" contributes the most profit: ${fmt(byProfit[0].profit)} at a ${byProfit[0].margin.toFixed(0)}% margin. ${byProfit.length > 1 ? `The weakest is "${worst.title}" at ${worst.margin.toFixed(0)}% margin${worst.margin < 10 ? '. Review its pricing, discounts or print costs' : ''}.` : ''}`,
        bars: byProfit.slice(0, 6).map(t => ({ label: t.title, value: M(t.profit) })) });
    }
    // 4. Rising expenses: this quarter-to-date vs same length previous period.
    const q0 = addDays(to, -89), pq0 = addDays(q0, -90), pq1 = addDays(q0, -1);
    const cur = rep.plCompute(q0, to, { hidePayroll: !perms.hasScope(ctx, 'payroll') }), old = rep.plCompute(pq0, pq1, { hidePayroll: !perms.hasScope(ctx, 'payroll') });
    const rises = cur.groups.expense.map(e => { const o = (old.groups.expense.find(x => x.name === e.name) || {}).amount || 0; return { name: e.name, cur: e.amount, old: o, inc: e.amount - o }; }).filter(x => x.inc > 0).sort((a, b) => b.inc - a.inc);
    const ce = cur.totals.expense, oe = old.totals.expense;
    out.push({ key: 'rising_expenses', title: 'Which expenses are increasing?', status: pc(ce, oe) > 10 ? 'warn' : 'neutral',
      text: `Operating expenses over the last 90 days were ${fmt(ce)}, ${ce >= oe ? 'up' : 'down'} ${oe ? Math.abs(pc(ce, oe)).toFixed(1) + '%' : ''} on the previous 90 days. ${rises.length ? `The largest increases were ${rises.slice(0, 3).map(r => `${r.name} (+${fmt(r.inc)})`).join(', ')}.` : 'No expense category increased.'}`,
      bars: rises.slice(0, 6).map(r => ({ label: r.name, value: M(r.inc) })) });
    // 5. Budget performance.
    const b = db.one("SELECT * FROM budgets WHERE status='approved' AND kind='budget' ORDER BY id DESC LIMIT 1");
    if (b && perms.hasScope(ctx, 'budgets')) {
      const ba = rep.budgetActual(b.id, from, to, { hidePayroll: false });
      const g = (k, w) => (ba.tot[k] ? ba.tot[k][w] : 0);
      const expB = g('cost_of_sales', 'b') + g('expense', 'b') + g('other_expense', 'b'), expA = g('cost_of_sales', 'a') + g('expense', 'a') + g('other_expense', 'a');
      out.push({ key: 'budget', title: 'Are we operating within budget?', status: expA <= expB && ba.netA >= ba.netB ? 'good' : expA > expB * 1.05 ? 'bad' : 'warn',
        text: `Year to date against "${b.name}": revenue is ${fmt(g('revenue', 'a'))} vs a budget of ${fmt(g('revenue', 'b'))} (${pc(g('revenue', 'a'), g('revenue', 'b')) === null ? '-' : pc(g('revenue', 'a'), g('revenue', 'b')).toFixed(1) + '%'}). Spending is ${fmt(expA)} vs ${fmt(expB)} budgeted, so the business is ${expA <= expB ? 'within' : 'over'} budget by ${fmt(Math.abs(expB - expA))}. Net profit is ${fmt(ba.netA)} against ${fmt(ba.netB)} planned.` });
    }
    // 6. Cash sufficiency.
    const cash = rep.cashBalance(to);
    const { openBills } = require('./expenses');
    let dueSoon = 0; for (const s of db.all('SELECT id FROM suppliers')) for (const bl of openBills(s.id)) if (!bl.due_date || bl.due_date <= addDays(to, 30)) dueSoon += bl.outstanding;
    const royP = ledger.accountBalance(ledger.acctId('royalties_payable'), to);
    const taxP = ledger.accountBalance(ledger.acctId('wht_payable'), to) + ledger.accountBalance(ledger.acctId('output_tax'), to);
    const monthlyBurn = Math.round((cur.totals.expense + cur.totals.other_expense) / 3);
    const arDue = db.one("SELECT COALESCE(SUM(total-amount_paid),0) v FROM sales_invoices WHERE status='posted' AND total>amount_paid AND due_date<=?", addDays(to, 30)).v;
    const obligations = dueSoon + royP + taxP + monthlyBurn;
    const cover = obligations ? cash / obligations : 99;
    out.push({ key: 'cash', title: 'Is cash flow sufficient to meet upcoming obligations?', status: cover >= 1.5 ? 'good' : cover >= 1 ? 'warn' : 'bad',
      text: `Cash and bank balances total ${fmt(cash)}. Over the next 30 days the business expects to pay about ${fmt(obligations)}: supplier bills ${fmt(dueSoon)}, royalties ${fmt(royP)}, taxes ${fmt(taxP)} and a month of running costs (${fmt(monthlyBurn)}). Customers owe ${fmt(arDue)} that is due by then. ${cover >= 1.5 ? 'Cash cover is comfortable.' : cover >= 1 ? 'Cash covers obligations but with little margin; chase receivables.' : 'Cash is NOT sufficient without collecting receivables. Act now.'} (cover ratio ${cover.toFixed(2)}×)`,
      metric: { cash: M(cash), obligations: M(obligations), receivables_due: M(arDue), cover } });
    // 7. Actual vs projections.
    const fc = db.all("SELECT * FROM budgets WHERE kind='forecast' AND fiscal_year_id=(SELECT fiscal_year_id FROM periods WHERE ? BETWEEN start_date AND end_date) ORDER BY id", to);
    if (fc.length && perms.hasScope(ctx, 'projections')) {
      const res = fc.map(f => ({ f, ba: rep.budgetActual(f.id, from, to) }));
      out.push({ key: 'projection', title: 'How does actual performance compare with projections?', status: 'info',
        text: `Year-to-date net profit is ${fmt(res[0].ba.netA)}. ${res.map(r => `The ${r.f.scenario} projection ("${r.f.name}") expected ${fmt(r.ba.netB)}`).join('; ')}. Performance is closest to the ${res.sort((a, b) => Math.abs(a.ba.netA - a.ba.netB) - Math.abs(b.ba.netA - b.ba.netB))[0].f.scenario} scenario.` });
    }
    // 8. Receivables collection.
    const over = db.one("SELECT COUNT(*) n, COALESCE(SUM(total-amount_paid),0) v FROM sales_invoices WHERE status='posted' AND total>amount_paid AND due_date<?", to);
    const ar = ledger.accountBalance(ledger.acctId('ar'), to);
    out.push({ key: 'receivables', title: 'Are customers paying on time?', status: ar && over.v / ar > 0.4 ? 'bad' : over.v > 0 ? 'warn' : 'good',
      text: `Customers owe ${fmt(ar)} in total. ${over.n ? `${over.n} invoice(s) worth ${fmt(over.v)} are past due (${ar ? (over.v / ar * 100).toFixed(0) : 0}% of receivables).` : 'No invoices are overdue.'}` });
    audit.log(ctx, 'insights.view', 'insights', null, 'Viewed management insights');
    return { as_of: to, insights: out };
  });

  // ---- Budgets ----
  api.get('/api/budgets', { perm: ['budgets', 'view'] }, (ctx) => {
    const list = db.all('SELECT b.*, f.name fy_name, u.full_name created_by_name FROM budgets b LEFT JOIN fiscal_years f ON f.id=b.fiscal_year_id LEFT JOIN users u ON u.id=b.created_by ORDER BY b.id DESC');
    return list.filter(b => perms.hasScope(ctx, b.kind === 'forecast' ? 'projections' : 'budgets')).map(b => ({ ...b, total_revenue: M(sumType(b.id, ['revenue', 'other_income'])), total_costs: M(sumType(b.id, ['cost_of_sales', 'expense', 'other_expense'])) }));
  });
  function sumType(id, types) { return db.one(`SELECT COALESCE(SUM(bl.amount),0) v FROM budget_lines bl JOIN accounts a ON a.id=bl.account_id WHERE bl.budget_id=? AND a.type IN (${types.map(() => '?').join(',')})`, id, ...types).v; }
  function loadBudget(ctx, id) {
    const b = db.one('SELECT b.*, f.start_date, f.end_date, f.name fy_name FROM budgets b LEFT JOIN fiscal_years f ON f.id=b.fiscal_year_id WHERE b.id=?', id); if (!b) throw notFound('Budget');
    perms.requireScope(ctx, b.kind === 'forecast' ? 'projections' : 'budgets');
    return b;
  }
  api.get('/api/budgets/:id', { perm: ['budgets', 'view'] }, (ctx) => {
    const b = loadBudget(ctx, ctx.params.id);
    const months = monthsBetween(b.start_date, b.end_date);
    const lines = db.all('SELECT bl.*, a.code, a.name, a.type, t.title FROM budget_lines bl JOIN accounts a ON a.id=bl.account_id LEFT JOIN titles t ON t.id=bl.title_id WHERE bl.budget_id=? ORDER BY a.code, t.title', b.id);
    const grid = new Map();
    for (const l of lines) { const k = `${l.account_id}|${l.title_id || ''}`; if (!grid.has(k)) grid.set(k, { account_id: l.account_id, title_id: l.title_id, code: l.code, name: l.name, type: l.type, title: l.title, months: Object.fromEntries(months.map(m => [m, 0])) }); grid.get(k).months[l.month] = M(l.amount); }
    return { ...b, months, rows: [...grid.values()] };
  });
  api.post('/api/budgets', { perm: ['budgets', 'create'] }, (ctx) => {
    const b = ctx.body;
    const kind = oneOf(b.kind || 'budget', 'Type', ['budget', 'forecast']);
    perms.requireScope(ctx, kind === 'forecast' ? 'projections' : 'budgets');
    const fy = db.one('SELECT * FROM fiscal_years WHERE id=?', int(b.fiscal_year_id, 'Financial year')); if (!fy) throw bad('Financial year not found');
    const scenario = oneOf(b.scenario || 'realistic', 'Scenario', ['optimistic', 'realistic', 'conservative']);
    return db.tx(() => {
      const id = db.insert('budgets', { name: str(b.name, 'Budget name', { max: 120 }), fiscal_year_id: fy.id, kind, scenario, notes: str(b.notes, 'Notes', { required: false }), created_by: ctx.user.id });
      const months = monthsBetween(fy.start_date, fy.end_date);
      // Seed from prior-year actuals with growth assumptions, or copy another budget with an adjustment.
      if (b.seed === 'actuals') {
        const rg = Number(b.revenue_growth || 0), cg = Number(b.cost_growth || 0);
        const pyMonths = months.map(m => `${Number(m.slice(0, 4)) - 1}${m.slice(4)}`);
        months.forEach((m, i) => {
          const bal = ledger.balances({ from: pyMonths[i] + '-01', to: endOfMonth(pyMonths[i]), excludeClosing: true });
          for (const a of db.all("SELECT * FROM accounts WHERE is_header=0 AND type IN ('revenue','cost_of_sales','expense','other_income','other_expense')")) {
            const x = bal.get(a.id); if (!x) continue;
            const credit = ['revenue', 'other_income'].includes(a.type);
            const amt = credit ? x.credit - x.debit : x.debit - x.credit;
            if (!amt) continue;
            db.insert('budget_lines', { budget_id: id, account_id: a.id, month: m, amount: Math.round(amt * (1 + (credit ? rg : cg) / 100)) });
          }
        });
      } else if (b.seed === 'copy' && b.copy_from) {
        const src = db.one('SELECT * FROM budgets WHERE id=?', b.copy_from); if (!src) throw bad('Source budget not found');
        const rg = Number(b.revenue_growth || 0), cg = Number(b.cost_growth || 0);
        const srcFy = db.one('SELECT * FROM fiscal_years WHERE id=?', src.fiscal_year_id); const srcMonths = monthsBetween(srcFy.start_date, srcFy.end_date);
        for (const l of db.all('SELECT bl.*, a.type FROM budget_lines bl JOIN accounts a ON a.id=bl.account_id WHERE budget_id=?', src.id)) {
          const credit = ['revenue', 'other_income'].includes(l.type);
          db.insert('budget_lines', { budget_id: id, account_id: l.account_id, title_id: l.title_id, month: months[srcMonths.indexOf(l.month)] || l.month, amount: Math.round(l.amount * (1 + (credit ? rg : cg) / 100)) });
        }
      }
      audit.log(ctx, 'budget.create', 'budget', id, `Created ${kind} "${b.name}" (${scenario})`);
      return { id };
    });
  });
  api.put('/api/budgets/:id/lines', { perm: ['budgets', 'edit'] }, (ctx) => {
    const b = loadBudget(ctx, ctx.params.id);
    if (b.status === 'approved' && !ctx.eff.isSuper) throw bad('Approved budgets are locked. Copy it to make a revision.');
    const months = monthsBetween(b.start_date, b.end_date);
    const rows = ctx.body.rows || [];
    db.tx(() => {
      db.run('DELETE FROM budget_lines WHERE budget_id=?', b.id);
      for (const r of rows) {
        const a = db.one('SELECT * FROM accounts WHERE id=?', int(r.account_id, 'Account'));
        if (!a || a.is_header || !ledger.PL_TYPES.includes(a.type)) throw bad('Budget lines must use income or expense accounts');
        for (const m of months) { const v = toMinor(r.months && r.months[m], `${a.name} ${m}`, { allowNegative: true }); if (v) db.insert('budget_lines', { budget_id: b.id, account_id: a.id, title_id: r.title_id || null, month: m, amount: v }); }
      }
    });
    audit.log(ctx, 'budget.edit', 'budget', b.id, `Edited lines of "${b.name}" (${rows.length} rows)`);
  });
  api.post('/api/budgets/:id/status', { perm: ['budgets', 'approve'] }, (ctx) => {
    const b = loadBudget(ctx, ctx.params.id);
    const status = oneOf(ctx.body.status, 'Status', ['draft', 'approved', 'archived']);
    db.run('UPDATE budgets SET status=?, approved_by=? WHERE id=?', status, status === 'approved' ? ctx.user.id : null, b.id);
    audit.log(ctx, 'budget.status', 'budget', b.id, `Budget "${b.name}" set to ${status}`);
  });
  api.del('/api/budgets/:id', { perm: ['budgets', 'delete'] }, (ctx) => {
    const b = loadBudget(ctx, ctx.params.id);
    if (b.status === 'approved') throw bad('Archive an approved budget instead of deleting it');
    db.run('DELETE FROM budget_lines WHERE budget_id=?', b.id); db.run('DELETE FROM budgets WHERE id=?', b.id);
    audit.log(ctx, 'budget.delete', 'budget', b.id, `Deleted draft budget "${b.name}"`);
  });

  // ---- Projections & scenario planning ----
  // Projects 12 months forward from a baseline (trailing actuals or a budget) under three scenarios.
  api.get('/api/projections', { perm: ['budgets', 'view'], scope: 'projections' }, (ctx) => {
    const q = ctx.query; const start = (q.start || addDays(today().slice(0, 7) + '-01', 32)).slice(0, 7);
    const horizon = Math.min(36, Math.max(3, Number(q.months || 12)));
    const months = []; { let [y, m] = start.split('-').map(Number); for (let i = 0; i < horizon; i++) { months.push(`${y}-${String(m).padStart(2, '0')}`); m++; if (m > 12) { m = 1; y++; } } }
    const scen = {
      optimistic: { rev: Number(q.opt_rev ?? 15), cost: Number(q.opt_cost ?? 5), collect: Number(q.opt_collect ?? 95) },
      realistic: { rev: Number(q.real_rev ?? 5), cost: Number(q.real_cost ?? 5), collect: Number(q.real_collect ?? 85) },
      conservative: { rev: Number(q.cons_rev ?? -10), cost: Number(q.cons_cost ?? 8), collect: Number(q.cons_collect ?? 70) },
    };
    // Baseline per calendar month (seasonality) from the trailing 12 months of actuals, or a chosen budget.
    const base = {}; let baseLabel;
    if (q.base && q.base.startsWith('budget:')) {
      const b = loadBudget(ctx, Number(q.base.split(':')[1])); baseLabel = `Budget: ${b.name}`;
      for (const l of db.all('SELECT bl.month, a.type, SUM(bl.amount) v FROM budget_lines bl JOIN accounts a ON a.id=bl.account_id WHERE bl.budget_id=? GROUP BY bl.month, a.type', b.id)) {
        const mm = l.month.slice(5); base[mm] = base[mm] || { rev: 0, cos: 0, opex: 0 };
        if (['revenue', 'other_income'].includes(l.type)) base[mm].rev += l.v; else if (l.type === 'cost_of_sales') base[mm].cos += l.v; else base[mm].opex += l.v;
      }
    } else {
      baseLabel = 'Trailing 12 months of actual results';
      for (const m of monthsBetween(addDays(today().slice(0, 7) + '-01', -365), addDays(today().slice(0, 7) + '-01', -1))) {
        const p = rep.plCompute(m + '-01', endOfMonth(m));
        base[m.slice(5)] = { rev: p.totals.revenue + p.totals.other_income, cos: p.totals.cost_of_sales, opex: p.totals.expense + p.totals.other_expense };
      }
    }
    const cash0 = rep.cashBalance(today());
    const ar0 = ledger.accountBalance(ledger.acctId('ar'));
    const out = {};
    for (const [k, s] of Object.entries(scen)) {
      let cash = cash0, ar = ar0; const rows = [];
      for (const m of months) {
        const b = base[m.slice(5)] || { rev: 0, cos: 0, opex: 0 };
        const rev = Math.round(b.rev * (1 + s.rev / 100));
        const cos = b.rev ? Math.round(b.cos / b.rev * rev) : b.cos; // cost of sales scales with volume
        const opex = Math.round(b.opex * (1 + s.cost / 100));
        const net = rev - cos - opex;
        const collected = Math.round((ar + rev) * s.collect / 100);
        ar = ar + rev - collected;
        cash = cash + collected - cos - opex;
        rows.push({ month: m, revenue: M(rev), cost_of_sales: M(cos), expenses: M(opex), net_profit: M(net), cash_in: M(collected), cash_out: M(cos + opex), closing_cash: M(cash) });
      }
      out[k] = { assumptions: s, rows, totals: { revenue: rows.reduce((a, r) => a + r.revenue, 0), net_profit: rows.reduce((a, r) => a + r.net_profit, 0), closing_cash: rows[rows.length - 1].closing_cash, lowest_cash: Math.min(...rows.map(r => r.closing_cash)) } };
    }
    // Book-by-book revenue projection (realistic growth applied to trailing title sales).
    const titles = db.all(`SELECT t.title, SUM(l.line_total) rev, SUM(l.quantity) units FROM sales_lines l JOIN sales_invoices i ON i.id=l.invoice_id JOIN titles t ON t.id=l.title_id WHERE i.status='posted' AND i.date>=? GROUP BY t.id ORDER BY rev DESC`, addDays(today(), -365))
      .map(t => ({ title: t.title, trailing_revenue: M(t.rev), trailing_units: t.units, ...Object.fromEntries(Object.entries(scen).map(([k, s]) => [k, M(Math.round(t.rev * (1 + s.rev / 100) * horizon / 12))])) }));
    // Printing / production cost projection from print history.
    const pr = db.one('SELECT COALESCE(SUM(printing_cost+other_cost),0) v, COALESCE(SUM(quantity),0) q FROM print_runs WHERE status=\'posted\' AND date>=?', addDays(today(), -365));
    return { base: baseLabel, months, opening_cash: M(cash0), opening_receivables: M(ar0), scenarios: out, titles,
      production: { trailing_cost: M(pr.v), trailing_copies: pr.q, ...Object.fromEntries(Object.entries(scen).map(([k, s]) => [k, M(Math.round(pr.v * (1 + s.rev / 100) * (1 + s.cost / 100) * horizon / 12))])) } };
  });
};
