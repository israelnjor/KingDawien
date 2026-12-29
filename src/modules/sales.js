'use strict';
// Sales & revenue, customers, receipts and accounts receivable.
const db = require('../db');
const audit = require('../audit');
const perms = require('../permissions');
const ledger = require('../ledger');
const inv = require('../inventory');
const workflow = require('../workflow');
const { bad, forbidden, notFound, str, int, date, toMinor, fromMinor, oneOf, today, addDays, daysBetween, pct } = require('../util');

const PAY_METHODS = ['cash', 'bank_transfer', 'mobile_money', 'cheque', 'card', 'credit'];

function registerGl(regId, label = 'Receiving account') {
  const r = db.one('SELECT * FROM bank_accounts WHERE id=?', regId);
  if (!r || !r.is_active) throw bad(`${label} is not valid`);
  return r.gl_account_id;
}
// Users without company-wide revenue access only see their own / assigned customers' sales.
function restricted(ctx) { return !perms.hasScope(ctx, 'company_revenue'); }
function customerFilter(ctx, alias = 'c') {
  if (!restricted(ctx)) return { sql: '', p: [] };
  return { sql: ` AND (${alias}.assigned_user_id = ? OR ${alias}.assigned_user_id IS NULL)`, p: [ctx.user.id] };
}

function invoiceOutstanding(i) { return i.status === 'posted' ? i.total - i.amount_paid : 0; }

workflow.register('sale', {
  table: 'sales_invoices', module: 'sales', label: 'Sales invoice', refField: 'invoice_no',
  amount: (d) => d.total,
  describe: (d) => `${(db.one('SELECT name FROM customers WHERE id=?', d.customer_id) || {}).name || ''} · ${d.channel}`,
  post: (ctx, d) => {
    const lines = db.all('SELECT * FROM sales_lines WHERE invoice_id=?', d.id);
    const jl = []; let cogs = 0;
    const cust = { customer_id: d.customer_id, department_id: d.department_id };
    for (const l of lines) {
      const gross = l.quantity * l.unit_price;
      jl.push({ account_id: l.revenue_account_id, credit: gross, title_id: l.title_id, memo: l.description, ...cust });
      if (l.discount) jl.push({ account_id: ledger.acctId('sales_discounts'), debit: l.discount, title_id: l.title_id, memo: 'Discount', ...cust });
      if (l.line_type === 'title') {
        const c = inv.issueCost(l.title_id, l.quantity);
        cogs += c;
        db.run('UPDATE sales_lines SET unit_cost=? WHERE id=?', Math.round(c / l.quantity), l.id);
        jl.push({ account_id: ledger.acctId('cogs'), debit: c, title_id: l.title_id, memo: 'Cost of books sold', ...cust });
        jl.push({ account_id: ledger.acctId('inventory'), credit: c, title_id: l.title_id, memo: 'Stock issued', ...cust });
      }
    }
    if (d.tax) {
      const tr = db.one('SELECT * FROM tax_rates WHERE code=?', d.tax_code);
      jl.push({ account_id: tr ? tr.account_id : ledger.acctId('output_tax'), credit: d.tax, memo: `Output tax ${d.tax_code}`, ...cust });
    }
    if (d.amount_paid) jl.push({ account_id: registerGl(d.deposit_account_id), debit: d.amount_paid, memo: `Payment received (${d.payment_method})`, ...cust });
    if (d.total - d.amount_paid) jl.push({ account_id: ledger.acctId('ar'), debit: d.total - d.amount_paid, memo: 'Credit sale', ...cust });
    const je = ledger.post(ctx, { date: d.date, description: `Sales invoice ${d.invoice_no}`, source_type: 'sales_invoice', source_id: d.id, lines: jl, is_demo: d.is_demo });
    for (const l of lines) if (l.line_type === 'title') {
      inv.issue({ title_id: l.title_id, qty: l.quantity, date: d.date, type: 'sale', source_type: 'sales_invoice', source_id: d.id, ref: d.invoice_no, created_by: ctx.user.id, journal_entry_id: je.id, is_demo: d.is_demo });
    }
    db.run('UPDATE sales_invoices SET cogs=? WHERE id=?', cogs, d.id);
    return je.id;
  },
  canReverse: (d) => {
    const r = db.all("SELECT ref, allocations FROM customer_receipts WHERE status='posted' AND customer_id=?", d.customer_id)
      .filter(x => JSON.parse(x.allocations || '[]').some(a => a.invoice_id === d.id));
    if (r.length) throw bad(`Reverse the customer receipt(s) ${r.map(x => x.ref).join(', ')} applied to this invoice first`);
    if (db.one('SELECT 1 FROM sales_lines WHERE invoice_id=? AND royalty_accrued>0', d.id)) throw bad('Royalties have already been accrued on this invoice. Post a credit adjustment instead of reversing.');
  },
  onReverse: (ctx, d, rdate) => { inv.reverseMovements('sales_invoice', d.id, rdate, ctx.user.id); },
});

workflow.register('receipt', {
  table: 'customer_receipts', module: 'receivables', label: 'Customer receipt',
  amount: (d) => d.amount,
  describe: (d) => (db.one('SELECT name FROM customers WHERE id=?', d.customer_id) || {}).name,
  post: (ctx, d) => {
    // Allocate to the chosen invoice, else oldest open invoices first.
    let left = d.amount; const allocs = [];
    const open = db.all("SELECT * FROM sales_invoices WHERE customer_id=? AND status='posted' AND total>amount_paid ORDER BY (id=?) DESC, date, id", d.customer_id, d.invoice_id || 0);
    const outstanding = open.reduce((s, i) => s + i.total - i.amount_paid, 0);
    if (d.amount > outstanding) throw bad(`Receipt (GHS ${fromMinor(d.amount).toFixed(2)}) is more than the customer owes (GHS ${fromMinor(outstanding).toFixed(2)})`);
    for (const i of open) { if (!left) break; const a = Math.min(left, i.total - i.amount_paid); allocs.push({ invoice_id: i.id, invoice_no: i.invoice_no, amount: a }); db.run('UPDATE sales_invoices SET amount_paid=amount_paid+? WHERE id=?', a, i.id); left -= a; }
    db.run('UPDATE customer_receipts SET allocations=? WHERE id=?', JSON.stringify(allocs), d.id);
    return ledger.post(ctx, { date: d.date, description: `Customer receipt ${d.ref}`, source_type: 'customer_receipt', source_id: d.id, is_demo: d.is_demo, lines: [
      { account_id: registerGl(d.deposit_account_id), debit: d.amount, customer_id: d.customer_id, memo: `Receipt (${d.method})` },
      { account_id: ledger.acctId('ar'), credit: d.amount, customer_id: d.customer_id, memo: allocs.map(a => a.invoice_no).join(', ') },
    ] }).id;
  },
  onReverse: (ctx, d) => { for (const a of JSON.parse(d.allocations || '[]')) db.run('UPDATE sales_invoices SET amount_paid=amount_paid-? WHERE id=?', a.amount, a.invoice_id); },
});

function invoiceView(i) {
  return { ...i, subtotal: fromMinor(i.subtotal), discount: fromMinor(i.discount), tax: fromMinor(i.tax), total: fromMinor(i.total), amount_paid: fromMinor(i.amount_paid), cogs: fromMinor(i.cogs), balance: fromMinor(invoiceOutstanding(i)), overdue_days: i.status === 'posted' && i.total > i.amount_paid && i.due_date ? Math.max(0, daysBetween(i.due_date, today())) : 0 };
}

module.exports = (api) => {
  // ---- Customers --------------------------------------------------------------
  api.get('/api/customers', { perm: ['receivables', 'view'] }, (ctx) => {
    const f = customerFilter(ctx);
    return db.all(`SELECT c.*, u.full_name assigned_to,
      (SELECT COALESCE(SUM(total-amount_paid),0) FROM sales_invoices i WHERE i.customer_id=c.id AND i.status='posted') balance,
      (SELECT COALESCE(SUM(total),0) FROM sales_invoices i WHERE i.customer_id=c.id AND i.status='posted') lifetime
      FROM customers c LEFT JOIN users u ON u.id=c.assigned_user_id WHERE 1=1 ${f.sql} ORDER BY c.name`, ...f.p)
      .map(c => ({ ...c, credit_limit: fromMinor(c.credit_limit), balance: fromMinor(c.balance), lifetime: fromMinor(c.lifetime) }));
  });
  api.post('/api/customers', { perm: ['receivables', 'create'] }, (ctx) => saveParty(ctx, 'customers', null));
  api.put('/api/customers/:id', { perm: ['receivables', 'edit'] }, (ctx) => saveParty(ctx, 'customers', +ctx.params.id));

  // Customer statement
  api.get('/api/customers/:id/statement', { perm: ['receivables', 'view'] }, (ctx) => {
    const c = db.one('SELECT * FROM customers WHERE id=?', ctx.params.id); if (!c) throw notFound('Customer');
    if (restricted(ctx) && c.assigned_user_id && c.assigned_user_id !== ctx.user.id) throw forbidden('This customer is not assigned to you');
    const from = ctx.query.from || '2000-01-01', to = ctx.query.to || today();
    const arId = ledger.acctId('ar');
    const opening = db.one('SELECT COALESCE(SUM(l.debit-l.credit),0) b FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id WHERE l.account_id=? AND l.customer_id=? AND e.date<?', arId, c.id, from).b;
    let bal = opening;
    const rows = db.all('SELECT e.date, e.ref, e.description, l.debit, l.credit FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id WHERE l.account_id=? AND l.customer_id=? AND e.date BETWEEN ? AND ? ORDER BY e.date, e.id', arId, c.id, from, to)
      .map(r => { bal += r.debit - r.credit; return { ...r, debit: fromMinor(r.debit), credit: fromMinor(r.credit), balance: fromMinor(bal) }; });
    const open = db.all("SELECT * FROM sales_invoices WHERE customer_id=? AND status='posted' AND total>amount_paid ORDER BY date", c.id).map(invoiceView);
    return { customer: c, from, to, opening: fromMinor(opening), rows, closing: fromMinor(bal), open_invoices: open };
  });

  // ---- Sales invoices ---------------------------------------------------------
  api.get('/api/sales', { perm: ['sales', 'view'] }, (ctx) => {
    const q = ctx.query; const where = ['1=1'], p = [];
    if (q.from) { where.push('i.date>=?'); p.push(q.from); }
    if (q.to) { where.push('i.date<=?'); p.push(q.to); }
    if (q.status) { where.push('i.status=?'); p.push(q.status); }
    if (q.channel) { where.push('i.channel=?'); p.push(q.channel); }
    if (q.customer_id) { where.push('i.customer_id=?'); p.push(q.customer_id); }
    if (q.search) { where.push('(i.invoice_no LIKE ? OR c.name LIKE ? OR i.salesperson LIKE ?)'); p.push(...Array(3).fill(`%${q.search}%`)); }
    if (restricted(ctx)) { where.push('(i.created_by=? OR c.assigned_user_id=?)'); p.push(ctx.user.id, ctx.user.id); }
    return db.all(`SELECT i.*, c.name customer, u.full_name created_by_name FROM sales_invoices i JOIN customers c ON c.id=i.customer_id LEFT JOIN users u ON u.id=i.created_by WHERE ${where.join(' AND ')} ORDER BY i.date DESC, i.id DESC LIMIT 2000`, ...p)
      .map(i => { const v = invoiceView(i); if (!perms.hasScope(ctx, 'profitability')) delete v.cogs; return v; });
  });
  api.get('/api/sales/:id', { perm: ['sales', 'view'] }, (ctx) => {
    const i = db.one('SELECT i.*, c.name customer, c.address customer_address, c.phone customer_phone, c.assigned_user_id FROM sales_invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=?', ctx.params.id);
    if (!i) throw notFound('Invoice');
    if (restricted(ctx) && i.created_by !== ctx.user.id && i.assigned_user_id !== ctx.user.id) throw forbidden('You can only view your own sales');
    const lines = db.all('SELECT l.*, t.title, t.isbn, a.name account FROM sales_lines l LEFT JOIN titles t ON t.id=l.title_id JOIN accounts a ON a.id=l.revenue_account_id WHERE invoice_id=?', i.id)
      .map(l => ({ ...l, unit_price: fromMinor(l.unit_price), discount: fromMinor(l.discount), line_total: fromMinor(l.line_total), unit_cost: perms.hasScope(ctx, 'profitability') ? fromMinor(l.unit_cost) : undefined }));
    const v = invoiceView(i); if (!perms.hasScope(ctx, 'profitability')) delete v.cogs;
    return { ...v, lines, company: { name: db.getSetting('company.name'), address: db.getSetting('company.address'), tin: db.getSetting('company.tin'), phone: db.getSetting('company.phone') } };
  });

  api.post('/api/sales', { perm: ['sales', 'create'] }, (ctx) => {
    const b = ctx.body;
    const d = date(b.date);
    ledger.assertOpenPeriod(d);
    const cust = db.one('SELECT * FROM customers WHERE id=?', int(b.customer_id, 'Customer'));
    if (!cust || !cust.is_active) throw bad('Select a valid customer');
    const channels = db.getSetting('sales.channels', []);
    const channel = oneOf(b.channel, 'Sales channel', channels);
    const method = oneOf(b.payment_method, 'Payment method', PAY_METHODS);
    const currency = b.currency || 'GHS';
    const cur = db.one('SELECT * FROM currencies WHERE code=? AND is_active=1', currency); if (!cur) throw bad('Currency is not configured');
    const fx = currency === 'GHS' ? 1 : Number(b.fx_rate || cur.rate_to_base);
    if (!(fx > 0)) throw bad('Exchange rate must be positive');
    if (!Array.isArray(b.lines) || !b.lines.length) throw bad('Add at least one item');
    const lines = b.lines.map((l, n) => {
      const type = oneOf(l.line_type || 'title', `Line ${n + 1} type`, ['title', 'service']);
      const qty = int(l.quantity, `Line ${n + 1} quantity`, { min: 1 });
      const unit = Math.round(toMinor(l.unit_price, `Line ${n + 1} unit price`, { allowZero: false }) * fx);
      const gross = qty * unit;
      let discount = l.discount_pct ? pct(gross, l.discount_pct) : Math.round(toMinor(l.discount, `Line ${n + 1} discount`) * fx);
      if (Number(l.discount_pct) < 0 || Number(l.discount_pct) > 100) throw bad('Discount must be between 0% and 100%');
      if (discount > gross) throw bad(`Line ${n + 1} discount exceeds its value`);
      let title_id = null, revenue_account_id, description = str(l.description, 'Description', { required: false });
      if (type === 'title') {
        const t = db.one('SELECT * FROM titles WHERE id=?', int(l.title_id, `Line ${n + 1} book`)); if (!t) throw bad(`Line ${n + 1}: book not found`);
        if (t.qty_on_hand < qty) throw bad(`Insufficient stock for "${t.title}": ${t.qty_on_hand} available`);
        title_id = t.id; revenue_account_id = ledger.acctId('rev_books'); description = description || t.title;
      } else {
        revenue_account_id = int(l.revenue_account_id, `Line ${n + 1} revenue account`);
        const a = db.one('SELECT * FROM accounts WHERE id=?', revenue_account_id);
        if (!a || !['revenue', 'other_income'].includes(a.type) || a.is_header) throw bad(`Line ${n + 1}: choose a revenue account`);
        if (!description) throw bad(`Line ${n + 1}: description is required`);
      }
      return { line_type: type, title_id, description, revenue_account_id, quantity: qty, unit_price: unit, discount, line_total: gross - discount };
    });
    const subtotal = lines.reduce((s, l) => s + l.quantity * l.unit_price, 0);
    const discount = lines.reduce((s, l) => s + l.discount, 0);
    let tax = 0, tax_code = b.tax_code || null;
    if (tax_code) { const tr = db.one("SELECT * FROM tax_rates WHERE code=? AND kind='output' AND is_active=1", tax_code); if (!tr) throw bad('Tax code not valid'); tax = pct(subtotal - discount, tr.rate); }
    const total = subtotal - discount + tax;
    let paid = method === 'credit' ? Math.round(toMinor(b.amount_paid, 'Amount paid') * fx) : (b.amount_paid === undefined || b.amount_paid === '' ? total : Math.round(toMinor(b.amount_paid, 'Amount paid') * fx));
    if (Math.abs(paid - total) <= 1 && method !== 'credit') paid = total;
    if (paid > total) throw bad('Amount paid cannot exceed the invoice total');
    if (method !== 'credit' && paid < total) throw bad('For part-payments choose "credit" as payment method and enter the deposit received');
    if (paid > 0 && !b.deposit_account_id) throw bad('Choose the cash/bank account that received the payment');
    if (cust.credit_limit > 0 && total - paid > 0) {
      const owed = db.one("SELECT COALESCE(SUM(total-amount_paid),0) o FROM sales_invoices WHERE customer_id=? AND status IN ('posted','pending')", cust.id).o;
      if (owed + total - paid > cust.credit_limit && !(b.override_credit_limit && perms.can(ctx, 'receivables', 'approve')))
        throw bad(`This sale takes ${cust.name} over their credit limit of GHS ${fromMinor(cust.credit_limit).toFixed(2)} (current balance GHS ${fromMinor(owed).toFixed(2)})`);
    }
    const invoice_no = b.invoice_no ? str(b.invoice_no, 'Invoice number', { max: 30 }) : db.nextSeq('inv', 'INV-', 6);
    if (db.one('SELECT 1 FROM sales_invoices WHERE invoice_no=?', invoice_no)) throw bad(`Invoice number ${invoice_no} already exists (duplicate prevented)`);
    const id = db.tx(() => {
      const id = db.insert('sales_invoices', {
        invoice_no, date: d, due_date: b.due_date ? date(b.due_date, 'Due date') : addDays(d, cust.payment_terms_days || 0), customer_id: cust.id, channel,
        salesperson: str(b.salesperson, 'Salesperson', { required: false }) || ctx.user.full_name, payment_method: method,
        deposit_account_id: paid > 0 ? int(b.deposit_account_id, 'Receiving account') : null, currency, fx_rate: fx,
        subtotal, discount, tax, total, amount_paid: paid, tax_code, department_id: b.department_id || null,
        notes: str(b.notes, 'Notes', { required: false, max: 1000 }), client_key: b.client_key || null, created_by: ctx.user.id,
      });
      for (const l of lines) db.insert('sales_lines', { invoice_id: id, ...l });
      audit.log(ctx, 'sale.create', 'sale', id, `Sales invoice ${invoice_no} for ${cust.name}: GHS ${fromMinor(total).toFixed(2)}`, null, { invoice_no, total: fromMinor(total), channel, method });
      return id;
    });
    return { ...workflow.submit(ctx, 'sale', id), invoice_no };
  });

  // Sales summary by title / customer / channel / month / salesperson.
  api.get('/api/sales-summary', { perm: ['sales', 'view'] }, (ctx) => {
    const from = ctx.query.from || `${today().slice(0, 4)}-01-01`, to = ctx.query.to || today();
    const own = restricted(ctx);
    const base = `FROM sales_lines l JOIN sales_invoices i ON i.id=l.invoice_id JOIN customers c ON c.id=i.customer_id LEFT JOIN titles t ON t.id=l.title_id
      WHERE i.status='posted' AND i.date BETWEEN ? AND ? ${own ? 'AND (i.created_by=? OR c.assigned_user_id=?)' : ''}`;
    const p = own ? [from, to, ctx.user.id, ctx.user.id] : [from, to];
    const g = (expr, label) => db.all(`SELECT ${expr} AS key, SUM(l.quantity) units, SUM(l.line_total) revenue, SUM(l.unit_cost*l.quantity) cost, COUNT(DISTINCT i.id) invoices ${base} GROUP BY key ORDER BY revenue DESC`, ...p)
      .map(r => ({ [label]: r.key || '(services)', units: r.units, invoices: r.invoices, revenue: fromMinor(r.revenue), ...(perms.hasScope(ctx, 'profitability') ? { gross_profit: fromMinor(r.revenue - r.cost) } : {}) }));
    return { from, to, own_only: own, by_title: g('t.title', 'title'), by_customer: g('c.name', 'customer'), by_channel: g('i.channel', 'channel'), by_month: g("substr(i.date,1,7)", 'month').sort((a, b) => a.month.localeCompare(b.month)), by_salesperson: g('i.salesperson', 'salesperson') };
  });

  // ---- Receipts -------------------------------------------------------------
  api.get('/api/receipts', { perm: ['receivables', 'view'] }, (ctx) => {
    const own = restricted(ctx);
    return db.all(`SELECT r.*, c.name customer, u.full_name created_by_name FROM customer_receipts r JOIN customers c ON c.id=r.customer_id LEFT JOIN users u ON u.id=r.created_by ${own ? 'WHERE r.created_by=? OR c.assigned_user_id=?' : ''} ORDER BY r.date DESC, r.id DESC LIMIT 1000`, ...(own ? [ctx.user.id, ctx.user.id] : []))
      .map(r => ({ ...r, amount: fromMinor(r.amount), allocations: JSON.parse(r.allocations || '[]').map(a => ({ ...a, amount: fromMinor(a.amount) })) }));
  });
  api.post('/api/receipts', { perm: ['receivables', 'create'] }, (ctx) => {
    const b = ctx.body; const d = date(b.date); ledger.assertOpenPeriod(d);
    const cust = db.one('SELECT * FROM customers WHERE id=?', int(b.customer_id, 'Customer')); if (!cust) throw bad('Customer not found');
    const amount = toMinor(b.amount, 'Amount', { allowZero: false });
    const owed = db.one("SELECT COALESCE(SUM(total-amount_paid),0) o FROM sales_invoices WHERE customer_id=? AND status='posted'", cust.id).o;
    if (amount > owed) throw bad(`${cust.name} owes GHS ${fromMinor(owed).toFixed(2)}; the receipt cannot exceed this`);
    if (b.invoice_id) { const i = db.one("SELECT * FROM sales_invoices WHERE id=? AND customer_id=? AND status='posted'", b.invoice_id, cust.id); if (!i) throw bad('Invoice does not belong to this customer or is not posted'); }
    registerGl(int(b.deposit_account_id, 'Receiving account'));
    const id = db.insert('customer_receipts', {
      ref: db.nextSeq('rct', 'RCT-', 6), date: d, customer_id: cust.id, invoice_id: b.invoice_id || null, amount, method: oneOf(b.method, 'Method', PAY_METHODS.filter(m => m !== 'credit')),
      deposit_account_id: +b.deposit_account_id, notes: str(b.notes, 'Notes', { required: false }), created_by: ctx.user.id, client_key: b.client_key || null,
    });
    audit.log(ctx, 'receipt.create', 'receipt', id, `Receipt from ${cust.name}: GHS ${fromMinor(amount).toFixed(2)}`);
    return workflow.submit(ctx, 'receipt', id);
  });

  // ---- Receivables aging --------------------------------------------------------
  api.get('/api/receivables', { perm: ['receivables', 'view'] }, (ctx) => {
    const f = customerFilter(ctx);
    const asOf = ctx.query.as_of || today();
    const rows = db.all(`SELECT i.*, c.name customer FROM sales_invoices i JOIN customers c ON c.id=i.customer_id WHERE i.status='posted' AND i.total>i.amount_paid AND i.date<=? ${f.sql} ORDER BY i.due_date`, asOf, ...f.p);
    return rows.map(i => { const v = invoiceView(i); v.overdue_days = Math.max(0, daysBetween(i.due_date || i.date, asOf)); v.bucket = v.overdue_days === 0 ? 'Current' : v.overdue_days <= 30 ? '1–30' : v.overdue_days <= 60 ? '31–60' : v.overdue_days <= 90 ? '61–90' : '90+'; return v; });
  });

  function saveParty(ctx, table, id) {
    const b = ctx.body;
    const rec = {
      name: str(b.name, 'Name', { max: 150 }), kind: str(b.kind, 'Type', { required: false }), contact: str(b.contact, 'Contact person', { required: false }),
      phone: str(b.phone, 'Phone', { required: false, max: 40 }), email: str(b.email, 'Email', { required: false }), address: str(b.address, 'Address', { required: false }),
      tin: str(b.tin, 'TIN', { required: false, max: 30 }), payment_terms_days: b.payment_terms_days === undefined || b.payment_terms_days === '' ? 30 : int(b.payment_terms_days, 'Payment terms', { min: 0 }),
      is_active: b.is_active === false ? 0 : 1,
    };
    if (table === 'customers') {
      rec.credit_limit = toMinor(b.credit_limit, 'Credit limit');
      if (b.assigned_user_id !== undefined) rec.assigned_user_id = b.assigned_user_id || null;
    }
    const before = id ? db.one(`SELECT * FROM ${table} WHERE id=?`, id) : null;
    if (id && !before) throw notFound('Record');
    if (id) db.update(table, id, rec); else id = db.insert(table, rec);
    audit.log(ctx, `${table}.save`, table, id, `${before ? 'Updated' : 'Created'} ${table.slice(0, -1)} ${rec.name}`, before, rec);
    return { id };
  }
  module.exports.saveParty = saveParty;
};
module.exports.registerGl = registerGl;
module.exports.PAY_METHODS = PAY_METHODS;
