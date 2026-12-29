'use strict';
// Expenses, suppliers, supplier payments and accounts payable.
const db = require('../db');
const audit = require('../audit');
const perms = require('../permissions');
const ledger = require('../ledger');
const workflow = require('../workflow');
const { registerGl } = require('./sales');
const { bad, forbidden, notFound, str, int, date, toMinor, fromMinor, oneOf, today, addDays, daysBetween, pct } = require('../util');

const EXP_METHODS = ['cash', 'bank_transfer', 'mobile_money', 'cheque', 'card', 'petty_cash', 'credit'];

// Cash & petty cash cannot go below zero.
function assertFunds(regId, amount, excludeNone = true) {
  const r = db.one('SELECT * FROM bank_accounts WHERE id=?', regId);
  if (!r) throw bad('Payment account not found');
  if (['cash', 'petty_cash'].includes(r.kind)) {
    const bal = ledger.accountBalance(r.gl_account_id);
    if (amount > bal) throw bad(`Insufficient funds in ${r.name}: balance GHS ${fromMinor(bal).toFixed(2)}, payment GHS ${fromMinor(amount).toFixed(2)}`);
  }
}
const payable = (e) => e.total - e.wht;

workflow.register('expense', {
  table: 'expenses', module: 'expenses', label: 'Expense', amount: (d) => d.total,
  describe: (d) => d.description,
  post: (ctx, d) => {
    const tags = { supplier_id: d.supplier_id, department_id: d.department_id };
    const jl = [{ account_id: d.account_id, debit: d.amount, memo: d.description, ...tags }];
    if (d.input_tax) jl.push({ account_id: ledger.acctId('input_tax'), debit: d.input_tax, memo: 'Input tax', ...tags });
    if (d.wht) jl.push({ account_id: ledger.acctId('wht_payable'), credit: d.wht, memo: 'Withholding tax deducted', ...tags });
    if (d.payment_method === 'credit') jl.push({ account_id: ledger.acctId('ap'), credit: payable(d), memo: d.supplier_invoice_no || d.description, ...tags });
    else { assertFunds(d.pay_account_id, payable(d)); jl.push({ account_id: registerGl(d.pay_account_id, 'Payment account'), credit: payable(d), memo: d.description, ...tags }); }
    return ledger.post(ctx, { date: d.date, description: `Expense ${d.ref}: ${d.description}`, source_type: 'expense', source_id: d.id, lines: jl, is_demo: d.is_demo }).id;
  },
  canReverse: (d) => {
    if (d.payment_method === 'credit' && d.amount_paid > 0) throw bad('Payments have been made against this bill. Reverse the supplier payment(s) first.');
  },
});

workflow.register('supplier_payment', {
  table: 'supplier_payments', module: 'payables', label: 'Supplier payment', amount: (d) => d.amount,
  describe: (d) => (db.one('SELECT name FROM suppliers WHERE id=?', d.supplier_id) || {}).name,
  post: (ctx, d) => {
    assertFunds(d.pay_account_id, d.amount);
    const bills = openBills(d.supplier_id);
    if (d.bill_type && d.bill_id) bills.sort((a, b) => (b.type === d.bill_type && b.id === d.bill_id) - (a.type === d.bill_type && a.id === d.bill_id));
    const owed = bills.reduce((s, b) => s + b.outstanding, 0);
    if (d.amount > owed) throw bad(`Payment exceeds the amount owed to this supplier (GHS ${fromMinor(owed).toFixed(2)})`);
    let left = d.amount; const allocs = [];
    for (const b of bills) { if (!left) break; const a = Math.min(left, b.outstanding); allocs.push({ type: b.type, id: b.id, ref: b.ref, amount: a }); db.run(`UPDATE ${b.type === 'expense' ? 'expenses' : 'print_runs'} SET amount_paid=amount_paid+? WHERE id=?`, a, b.id); left -= a; }
    db.run('UPDATE supplier_payments SET allocations=? WHERE id=?', JSON.stringify(allocs), d.id);
    return ledger.post(ctx, { date: d.date, description: `Supplier payment ${d.ref}`, source_type: 'supplier_payment', source_id: d.id, is_demo: d.is_demo, lines: [
      { account_id: ledger.acctId('ap'), debit: d.amount, supplier_id: d.supplier_id, memo: allocs.map(a => a.ref).join(', ') },
      { account_id: registerGl(d.pay_account_id), credit: d.amount, supplier_id: d.supplier_id, memo: `Payment (${d.method})` },
    ] }).id;
  },
  onReverse: (ctx, d) => { for (const a of JSON.parse(d.allocations || '[]')) db.run(`UPDATE ${a.type === 'expense' ? 'expenses' : 'print_runs'} SET amount_paid=amount_paid-? WHERE id=?`, a.amount, a.id); },
});

// Posted credit bills (expenses & print runs) with an outstanding balance, oldest first.
function openBills(supplierId, asOf = null) {
  const p = asOf ? [supplierId, asOf] : [supplierId];
  const exp = db.all(`SELECT id, ref, date, due_date, total-wht AS amount, amount_paid, description FROM expenses WHERE supplier_id=? AND status='posted' AND payment_method='credit' ${asOf ? 'AND date<=?' : ''}`, ...p).map(e => ({ ...e, type: 'expense' }));
  const pr = db.all(`SELECT r.id, r.ref, r.date, r.due_date, r.printing_cost+r.other_cost AS amount, r.amount_paid, 'Print run: ' || t.title AS description FROM print_runs r JOIN titles t ON t.id=r.title_id WHERE r.supplier_id=? AND r.status='posted' AND r.payment_method='credit' ${asOf ? 'AND r.date<=?' : ''}`, ...p).map(e => ({ ...e, type: 'print_run' }));
  return [...exp, ...pr].map(b => ({ ...b, outstanding: b.amount - b.amount_paid })).filter(b => b.outstanding > 0).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
}

function canSeeAccount(ctx, accountId) {
  const a = db.one('SELECT sensitivity FROM accounts WHERE id=?', accountId);
  return !(a && a.sensitivity === 'payroll' && !perms.hasScope(ctx, 'payroll'));
}

module.exports = (api) => {
  // ---- Suppliers ----
  api.get('/api/suppliers', { perm: ['payables', 'view'] }, (ctx) => db.all('SELECT * FROM suppliers ORDER BY name').map(s => {
    const bills = openBills(s.id);
    return { ...s, balance: perms.hasScope(ctx, 'supplier_payments') ? fromMinor(bills.reduce((a, b) => a + b.outstanding, 0)) : null, open_bills: bills.length };
  }));
  api.post('/api/suppliers', { perm: ['payables', 'create'] }, (ctx) => require('./sales').saveParty(ctx, 'suppliers', null));
  api.put('/api/suppliers/:id', { perm: ['payables', 'edit'] }, (ctx) => require('./sales').saveParty(ctx, 'suppliers', +ctx.params.id));
  api.get('/api/suppliers/:id/statement', { perm: ['payables', 'view'], scope: 'supplier_payments' }, (ctx) => {
    const s = db.one('SELECT * FROM suppliers WHERE id=?', ctx.params.id); if (!s) throw notFound('Supplier');
    const from = ctx.query.from || '2000-01-01', to = ctx.query.to || today();
    const ap = ledger.acctId('ap');
    const opening = db.one('SELECT COALESCE(SUM(l.credit-l.debit),0) b FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id WHERE l.account_id=? AND l.supplier_id=? AND e.date<?', ap, s.id, from).b;
    let bal = opening;
    const rows = db.all('SELECT e.date, e.ref, e.description, l.debit, l.credit FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id WHERE l.account_id=? AND l.supplier_id=? AND e.date BETWEEN ? AND ? ORDER BY e.date, e.id', ap, s.id, from, to)
      .map(r => { bal += r.credit - r.debit; return { ...r, debit: fromMinor(r.debit), credit: fromMinor(r.credit), balance: fromMinor(bal) }; });
    const payments = db.all("SELECT * FROM supplier_payments WHERE supplier_id=? AND status='posted' ORDER BY date DESC", s.id).map(p => ({ ...p, amount: fromMinor(p.amount) }));
    return { supplier: s, from, to, opening: fromMinor(opening), rows, closing: fromMinor(bal), open_bills: openBills(s.id).map(b => ({ ...b, amount: fromMinor(b.amount), amount_paid: fromMinor(b.amount_paid), outstanding: fromMinor(b.outstanding) })), payments };
  });

  // ---- Expenses ----
  api.get('/api/expenses', { perm: ['expenses', 'view'] }, (ctx) => {
    const q = ctx.query; const where = ['1=1'], p = [];
    if (q.from) { where.push('e.date>=?'); p.push(q.from); }
    if (q.to) { where.push('e.date<=?'); p.push(q.to); }
    if (q.status) { where.push('e.status=?'); p.push(q.status); }
    if (q.account_id) { where.push('e.account_id=?'); p.push(q.account_id); }
    if (q.department_id) { where.push('e.department_id=?'); p.push(q.department_id); }
    if (q.search) { where.push('(e.ref LIKE ? OR e.description LIKE ? OR s.name LIKE ? OR e.beneficiary LIKE ?)'); p.push(...Array(4).fill(`%${q.search}%`)); }
    if (!perms.hasScope(ctx, 'payroll')) where.push("(a.sensitivity IS NULL OR a.sensitivity<>'payroll')");
    if (!perms.hasScope(ctx, 'company_expenses')) { where.push('e.created_by=?'); p.push(ctx.user.id); }
    return db.all(`SELECT e.*, a.code account_code, a.name account_name, s.name supplier, d.name department, u.full_name created_by_name, ap.full_name approved_by_name, at.original_name attachment_name
      FROM expenses e JOIN accounts a ON a.id=e.account_id LEFT JOIN suppliers s ON s.id=e.supplier_id LEFT JOIN departments d ON d.id=e.department_id
      LEFT JOIN users u ON u.id=e.created_by LEFT JOIN users ap ON ap.id=e.approved_by LEFT JOIN attachments at ON at.id=e.attachment_id
      WHERE ${where.join(' AND ')} ORDER BY e.date DESC, e.id DESC LIMIT 2000`, ...p)
      .map(e => ({ ...e, amount: fromMinor(e.amount), input_tax: fromMinor(e.input_tax), wht: fromMinor(e.wht), total: fromMinor(e.total), amount_paid: fromMinor(e.amount_paid), outstanding: e.payment_method === 'credit' && e.status === 'posted' ? fromMinor(payable(e) - e.amount_paid) : 0 }));
  });

  api.post('/api/expenses', { perm: ['expenses', 'create'] }, (ctx) => {
    const b = ctx.body; const d = date(b.date); ledger.assertOpenPeriod(d);
    const account_id = int(b.account_id, 'Expense account');
    const a = db.one('SELECT * FROM accounts WHERE id=?', account_id);
    if (!a || a.is_header || !a.is_active || !['expense', 'cost_of_sales', 'other_expense', 'asset'].includes(a.type)) throw bad('Choose a valid expense (or asset) account');
    if (!canSeeAccount(ctx, account_id)) throw forbidden('You are not authorised to record payroll expenses');
    const method = oneOf(b.payment_method, 'Payment method', EXP_METHODS);
    const currency = b.currency || 'GHS';
    const cur = db.one('SELECT * FROM currencies WHERE code=? AND is_active=1', currency); if (!cur) throw bad('Currency is not configured');
    const fx = currency === 'GHS' ? 1 : Number(b.fx_rate || cur.rate_to_base);
    const amount = Math.round(toMinor(b.amount, 'Amount', { allowZero: false }) * fx);
    let input_tax = 0, wht = 0;
    if (b.input_tax_code) { const t = db.one("SELECT * FROM tax_rates WHERE code=? AND kind='input'", b.input_tax_code); if (!t) throw bad('Input tax code not valid'); input_tax = pct(amount, t.rate); }
    if (b.wht_code) { const t = db.one("SELECT * FROM tax_rates WHERE code=? AND kind='withholding'", b.wht_code); if (!t) throw bad('Withholding tax code not valid'); wht = pct(amount, t.rate); }
    const supplier_id = b.supplier_id ? int(b.supplier_id, 'Supplier') : null;
    if (method === 'credit' && !supplier_id) throw bad('A supplier is required for expenses on credit');
    let pay_account_id = null;
    if (method !== 'credit') {
      pay_account_id = int(b.pay_account_id, 'Paid from account');
      const reg = db.one('SELECT * FROM bank_accounts WHERE id=?', pay_account_id); if (!reg) throw bad('Paid-from account not found');
      if (method === 'petty_cash' && reg.kind !== 'petty_cash') throw bad('Select the petty cash account for petty cash payments');
    }
    const total = amount + input_tax;
    // Duplicate detection: same supplier/beneficiary, amount and date.
    const dup = db.one(`SELECT ref FROM expenses WHERE date=? AND total=? AND status IN ('pending','posted') AND (COALESCE(supplier_id,0)=COALESCE(?,0)) AND (COALESCE(supplier_invoice_no,'')=COALESCE(?,'') OR beneficiary=?)`, d, total, supplier_id, b.supplier_invoice_no || '', b.beneficiary || '');
    if (dup && !b.confirm_duplicate) throw bad(`Possible duplicate of ${dup.ref} (same date, payee and amount). Tick "This is not a duplicate" to continue.`, { duplicate: dup.ref });
    if (b.supplier_invoice_no && supplier_id) {
      const d2 = db.one("SELECT ref FROM expenses WHERE supplier_id=? AND supplier_invoice_no=? AND status IN ('pending','posted')", supplier_id, b.supplier_invoice_no);
      if (d2) throw bad(`Supplier invoice ${b.supplier_invoice_no} is already recorded as ${d2.ref}`);
    }
    const id = db.insert('expenses', {
      ref: db.nextSeq('exp', 'EXP-', 6), date: d, account_id, category: a.name, description: str(b.description, 'Description'), supplier_id,
      beneficiary: str(b.beneficiary, 'Beneficiary', { required: false }), supplier_invoice_no: str(b.supplier_invoice_no, 'Supplier invoice no.', { required: false, max: 50 }),
      currency, fx_rate: fx, amount, input_tax, wht, total, payment_method: method, pay_account_id,
      due_date: method === 'credit' ? (b.due_date ? date(b.due_date, 'Due date') : addDays(d, (db.one('SELECT payment_terms_days t FROM suppliers WHERE id=?', supplier_id) || { t: 30 }).t)) : null,
      amount_paid: method === 'credit' ? 0 : total - wht, responsible: str(b.responsible, 'Person responsible', { required: false }) || ctx.user.full_name,
      department_id: b.department_id || null, attachment_id: b.attachment_id || null, created_by: ctx.user.id, client_key: b.client_key || null,
    });
    audit.log(ctx, 'expense.create', 'expense', id, `Expense ${a.name}: GHS ${fromMinor(total).toFixed(2)} – ${b.description}`, null, { amount: fromMinor(amount), method });
    return workflow.submit(ctx, 'expense', id);
  });
  // Edit allowed only while pending (posted records are corrected by reversal).
  api.put('/api/expenses/:id', { perm: ['expenses', 'edit'] }, (ctx) => {
    const e = db.one('SELECT * FROM expenses WHERE id=?', ctx.params.id); if (!e) throw notFound('Expense');
    if (e.status !== 'pending') throw bad('Only pending expenses can be edited. Posted expenses must be reversed and re-entered.');
    const b = ctx.body; const ch = {};
    if (b.description !== undefined) ch.description = str(b.description, 'Description');
    if (b.responsible !== undefined) ch.responsible = str(b.responsible, 'Responsible', { required: false });
    if (b.department_id !== undefined) ch.department_id = b.department_id || null;
    if (b.attachment_id !== undefined) ch.attachment_id = b.attachment_id || null;
    if (b.amount !== undefined) { ch.amount = toMinor(b.amount, 'Amount', { allowZero: false }); ch.total = ch.amount + e.input_tax; }
    db.update('expenses', e.id, ch);
    audit.log(ctx, 'expense.edit', 'expense', e.id, `Edited pending expense ${e.ref}`, e, ch);
  });

  // ---- Payables ----
  api.get('/api/payables', { perm: ['payables', 'view'], scope: 'supplier_payments' }, (ctx) => {
    const asOf = ctx.query.as_of || today();
    const out = [];
    for (const s of db.all('SELECT * FROM suppliers')) for (const b of openBills(s.id, asOf)) {
      const od = b.due_date ? Math.max(0, daysBetween(b.due_date, asOf)) : 0;
      out.push({ ...b, supplier_id: s.id, supplier: s.name, amount: fromMinor(b.amount), amount_paid: fromMinor(b.amount_paid), outstanding: fromMinor(b.outstanding), overdue_days: od, bucket: od === 0 ? 'Current' : od <= 30 ? '1–30' : od <= 60 ? '31–60' : od <= 90 ? '61–90' : '90+' });
    }
    return out.sort((a, b) => (a.due_date || '').localeCompare(b.due_date || ''));
  });
  api.get('/api/supplier-payments', { perm: ['payables', 'view'], scope: 'supplier_payments' }, () => db.all('SELECT p.*, s.name supplier, u.full_name created_by_name FROM supplier_payments p JOIN suppliers s ON s.id=p.supplier_id LEFT JOIN users u ON u.id=p.created_by ORDER BY p.date DESC, p.id DESC LIMIT 1000').map(p => ({ ...p, amount: fromMinor(p.amount), allocations: JSON.parse(p.allocations || '[]').map(a => ({ ...a, amount: fromMinor(a.amount) })) })));
  api.post('/api/supplier-payments', { perm: ['payables', 'create'] }, (ctx) => {
    const b = ctx.body; const d = date(b.date); ledger.assertOpenPeriod(d);
    const s = db.one('SELECT * FROM suppliers WHERE id=?', int(b.supplier_id, 'Supplier')); if (!s) throw bad('Supplier not found');
    const amount = toMinor(b.amount, 'Amount', { allowZero: false });
    const owed = openBills(s.id).reduce((a, x) => a + x.outstanding, 0);
    if (amount > owed) throw bad(`${s.name} is owed GHS ${fromMinor(owed).toFixed(2)}; the payment cannot exceed this`);
    registerGl(int(b.pay_account_id, 'Paid from'));
    const id = db.insert('supplier_payments', {
      ref: db.nextSeq('spay', 'SPY-', 6), date: d, supplier_id: s.id, bill_type: b.bill_type || null, bill_id: b.bill_id || null, amount,
      method: oneOf(b.method, 'Method', EXP_METHODS.filter(m => !['credit', 'petty_cash'].includes(m))), pay_account_id: +b.pay_account_id,
      notes: str(b.notes, 'Notes', { required: false }), created_by: ctx.user.id, client_key: b.client_key || null,
    });
    audit.log(ctx, 'supplier_payment.create', 'supplier_payment', id, `Payment to ${s.name}: GHS ${fromMinor(amount).toFixed(2)}`);
    return workflow.submit(ctx, 'supplier_payment', id);
  });
};
module.exports.openBills = openBills;
module.exports.assertFunds = assertFunds;
