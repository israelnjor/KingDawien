'use strict';
// Book titles, print runs (production costs), stock adjustments and stock movements.
const db = require('../db');
const audit = require('../audit');
const perms = require('../permissions');
const ledger = require('../ledger');
const inv = require('../inventory');
const workflow = require('../workflow');
const { registerGl } = require('./sales');
const { assertFunds } = require('./expenses');
const { bad, notFound, str, int, date, toMinor, fromMinor, oneOf, today, addDays } = require('../util');

workflow.register('print_run', {
  table: 'print_runs', module: 'inventory', label: 'Print run', amount: (d) => d.printing_cost + d.other_cost,
  describe: (d) => `${d.quantity} copies of ${(db.one('SELECT title FROM titles WHERE id=?', d.title_id) || {}).title}`,
  post: (ctx, d) => {
    const total = d.printing_cost + d.other_cost;
    const tags = { title_id: d.title_id, supplier_id: d.supplier_id };
    const credit = d.payment_method === 'credit'
      ? { account_id: ledger.acctId('ap'), credit: total, memo: `Print run ${d.ref}`, ...tags }
      : (assertFunds(d.pay_account_id, total), { account_id: registerGl(d.pay_account_id), credit: total, memo: `Print run ${d.ref}`, ...tags });
    const je = ledger.post(ctx, { date: d.date, description: `Print run ${d.ref}: ${d.quantity} copies`, source_type: 'print_run', source_id: d.id, is_demo: d.is_demo, lines: [
      { account_id: ledger.acctId('inventory'), debit: total, memo: `Printing ${d.printing_cost / 100} + production ${d.other_cost / 100}`, ...tags }, credit] });
    inv.receive({ title_id: d.title_id, qty: d.quantity, total_cost: total, date: d.date, type: 'receipt', source_type: 'print_run', source_id: d.id, ref: d.ref, created_by: ctx.user.id, journal_entry_id: je.id, is_demo: d.is_demo });
    if (d.payment_method !== 'credit') db.run('UPDATE print_runs SET amount_paid=? WHERE id=?', total, d.id);
    return je.id;
  },
  canReverse: (d) => { if (d.payment_method === 'credit' && d.amount_paid > 0) throw bad('Reverse the supplier payments for this print run first'); },
  onReverse: (ctx, d, rdate) => inv.reverseMovements('print_run', d.id, rdate, ctx.user.id),
});

workflow.register('stock_adjustment', {
  table: 'stock_adjustments', module: 'inventory', label: 'Stock adjustment',
  amount: (d) => Math.abs(d.qty) * (d.unit_cost || (db.one('SELECT avg_cost FROM titles WHERE id=?', d.title_id) || {}).avg_cost || 0),
  describe: (d) => `${d.type}: ${d.qty} × ${(db.one('SELECT title FROM titles WHERE id=?', d.title_id) || {}).title}`,
  post: (ctx, d) => {
    const invAcc = ledger.acctId('inventory'); const tags = { title_id: d.title_id };
    const mv = { title_id: d.title_id, date: d.date, source_type: 'stock_adjustment', source_id: d.id, ref: d.ref, notes: d.reason, created_by: ctx.user.id, is_demo: d.is_demo };
    if (d.type === 'opening' || (d.type === 'return' && d.qty > 0) || (d.type === 'adjustment' && d.qty > 0)) {
      const t = db.one('SELECT * FROM titles WHERE id=?', d.title_id);
      const unit = d.unit_cost != null ? d.unit_cost : t.avg_cost;
      const val = unit * Math.abs(d.qty);
      const contra = d.type === 'opening' ? ledger.acctId('opening_equity') : d.type === 'return' ? ledger.acctId('cogs') : ledger.acctId('inventory_writeoff');
      const je = val > 0 ? ledger.post(ctx, { date: d.date, description: `Stock ${d.type} ${d.ref}`, source_type: 'stock_adjustment', source_id: d.id, is_demo: d.is_demo, lines: [{ account_id: invAcc, debit: val, ...tags, memo: d.reason }, { account_id: contra, credit: val, ...tags, memo: d.reason }] }) : null;
      inv.receive({ ...mv, qty: Math.abs(d.qty), total_cost: val, type: d.type === 'adjustment' ? 'adjustment' : d.type, journal_entry_id: je && je.id });
      return je && je.id;
    }
    const qty = Math.abs(d.qty);
    const cost = inv.issueCost(d.title_id, qty);
    const debitAcc = d.type === 'complimentary' ? ledger.acctId('complimentary') : ledger.acctId('inventory_writeoff');
    const je = cost > 0 ? ledger.post(ctx, { date: d.date, description: `Stock ${d.type} ${d.ref}`, source_type: 'stock_adjustment', source_id: d.id, is_demo: d.is_demo, lines: [{ account_id: debitAcc, debit: cost, ...tags, memo: d.reason }, { account_id: invAcc, credit: cost, ...tags, memo: d.reason }] }) : null;
    inv.issue({ ...mv, qty, type: d.type === 'adjustment' ? 'adjustment' : d.type, cost, journal_entry_id: je && je.id });
    return je && je.id;
  },
  onReverse: (ctx, d, rdate) => inv.reverseMovements('stock_adjustment', d.id, rdate, ctx.user.id),
});

function titleView(ctx, t) {
  const canCost = perms.hasScope(ctx, 'profitability') || perms.can(ctx, 'inventory', 'edit');
  return { ...t, list_price: fromMinor(t.list_price), avg_cost: canCost ? fromMinor(t.avg_cost) : null, stock_value: canCost ? fromMinor(t.stock_value) : null, low_stock: t.qty_on_hand <= t.reorder_level };
}

module.exports = (api) => {
  api.get('/api/titles', { perm: ['inventory', 'view'] }, (ctx) => db.all('SELECT t.*, a.name author, d.name department FROM titles t LEFT JOIN authors a ON a.id=t.author_id LEFT JOIN departments d ON d.id=t.department_id ORDER BY t.title').map(t => titleView(ctx, t)));
  api.post('/api/titles', { perm: ['inventory', 'create'] }, (ctx) => saveTitle(ctx, null));
  api.put('/api/titles/:id', { perm: ['inventory', 'edit'] }, (ctx) => saveTitle(ctx, +ctx.params.id));
  function saveTitle(ctx, id) {
    const b = ctx.body;
    const isbn = str(b.isbn, 'ISBN / product code', { required: false, max: 20 });
    if (isbn && !/^[0-9Xx-]{8,20}$|^[A-Z0-9-]{3,20}$/i.test(isbn)) throw bad('ISBN / product code format is not valid');
    const rec = { isbn, title: str(b.title, 'Title', { max: 200 }), edition: str(b.edition, 'Edition', { required: false }), author_id: b.author_id || null, department_id: b.department_id || null, category: str(b.category, 'Category', { required: false }), list_price: toMinor(b.list_price, 'List price'), reorder_level: b.reorder_level ? int(b.reorder_level, 'Reorder level', { min: 0 }) : 0, is_active: b.is_active === false ? 0 : 1 };
    const before = id ? db.one('SELECT * FROM titles WHERE id=?', id) : null;
    if (id && !before) throw notFound('Title');
    if (id) db.update('titles', id, rec); else id = db.insert('titles', rec);
    audit.log(ctx, 'title.save', 'title', id, `${before ? 'Updated' : 'Added'} title ${rec.title}`, before, rec);
    return { id };
  }

  api.get('/api/titles/:id/movements', { perm: ['inventory', 'view'] }, (ctx) => {
    const t = db.one('SELECT * FROM titles WHERE id=?', ctx.params.id); if (!t) throw notFound('Title');
    let q = 0, v = 0;
    const canCost = perms.hasScope(ctx, 'profitability') || perms.can(ctx, 'inventory', 'edit');
    return { title: titleView(ctx, t), movements: db.all('SELECT * FROM inventory_movements WHERE title_id=? ORDER BY date, id', t.id).map(m => { q += m.qty; v += m.total_cost; return { ...m, unit_cost: canCost ? fromMinor(m.unit_cost) : null, total_cost: canCost ? fromMinor(m.total_cost) : null, balance_qty: q, balance_value: canCost ? fromMinor(v) : null }; }) };
  });

  api.get('/api/print-runs', { perm: ['inventory', 'view'] }, () => db.all('SELECT r.*, t.title, s.name supplier, u.full_name created_by_name FROM print_runs r JOIN titles t ON t.id=r.title_id LEFT JOIN suppliers s ON s.id=r.supplier_id LEFT JOIN users u ON u.id=r.created_by ORDER BY r.date DESC, r.id DESC')
    .map(r => ({ ...r, printing_cost: fromMinor(r.printing_cost), other_cost: fromMinor(r.other_cost), total_cost: fromMinor(r.printing_cost + r.other_cost), unit_cost: fromMinor(Math.round((r.printing_cost + r.other_cost) / r.quantity)), amount_paid: fromMinor(r.amount_paid) })));
  api.post('/api/print-runs', { perm: ['inventory', 'create'] }, (ctx) => {
    const b = ctx.body; const d = date(b.date); ledger.assertOpenPeriod(d);
    const t = db.one('SELECT * FROM titles WHERE id=?', int(b.title_id, 'Book title')); if (!t) throw bad('Title not found');
    const method = oneOf(b.payment_method, 'Payment method', ['credit', 'bank_transfer', 'cheque', 'mobile_money', 'cash']);
    const supplier_id = b.supplier_id ? int(b.supplier_id, 'Printer / supplier') : null;
    if (method === 'credit' && !supplier_id) throw bad('Select the printer/supplier for a print run on credit');
    const rec = { ref: db.nextSeq('prn', 'PRN-', 5), date: d, title_id: t.id, supplier_id, quantity: int(b.quantity, 'Quantity printed', { min: 1 }), printing_cost: toMinor(b.printing_cost, 'Printing cost'), other_cost: toMinor(b.other_cost, 'Other production cost'), edition: str(b.edition, 'Edition', { required: false }) || t.edition, payment_method: method, pay_account_id: method === 'credit' ? null : int(b.pay_account_id, 'Paid from'), due_date: method === 'credit' ? (b.due_date ? date(b.due_date) : addDays(d, 30)) : null, notes: str(b.notes, 'Notes', { required: false }), created_by: ctx.user.id, client_key: b.client_key || null };
    if (rec.printing_cost + rec.other_cost <= 0) throw bad('Enter the printing / production cost');
    const id = db.insert('print_runs', rec);
    audit.log(ctx, 'print_run.create', 'print_run', id, `Print run ${rec.ref}: ${rec.quantity} × ${t.title}, GHS ${fromMinor(rec.printing_cost + rec.other_cost).toFixed(2)}`);
    return workflow.submit(ctx, 'print_run', id);
  });

  api.get('/api/stock-adjustments', { perm: ['inventory', 'view'] }, () => db.all('SELECT s.*, t.title, u.full_name created_by_name FROM stock_adjustments s JOIN titles t ON t.id=s.title_id LEFT JOIN users u ON u.id=s.created_by ORDER BY s.date DESC, s.id DESC').map(s => ({ ...s, unit_cost: s.unit_cost == null ? null : fromMinor(s.unit_cost) })));
  api.post('/api/stock-adjustments', { perm: ['inventory', 'create'] }, (ctx) => {
    const b = ctx.body; const d = date(b.date); ledger.assertOpenPeriod(d);
    const t = db.one('SELECT * FROM titles WHERE id=?', int(b.title_id, 'Book title')); if (!t) throw bad('Title not found');
    const type = oneOf(b.type, 'Adjustment type', ['complimentary', 'damaged', 'return', 'opening', 'adjustment']);
    let qty = int(b.qty, 'Quantity');
    if (qty === 0) throw bad('Quantity cannot be zero');
    if (['complimentary', 'damaged'].includes(type)) { qty = -Math.abs(qty); if (-qty > t.qty_on_hand) throw bad(`Only ${t.qty_on_hand} copies in stock`); }
    if (['opening', 'return'].includes(type)) qty = Math.abs(qty);
    if (type === 'adjustment' && qty < 0 && -qty > t.qty_on_hand) throw bad(`Only ${t.qty_on_hand} copies in stock`);
    const unit_cost = type === 'opening' ? toMinor(b.unit_cost, 'Unit cost', { allowZero: false }) : (b.unit_cost ? toMinor(b.unit_cost, 'Unit cost') : null);
    const id = db.insert('stock_adjustments', { ref: db.nextSeq('stk', 'STK-', 5), date: d, title_id: t.id, type, qty, unit_cost, reason: str(b.reason, 'Reason'), created_by: ctx.user.id, client_key: b.client_key || null });
    audit.log(ctx, 'stock.adjust', 'stock_adjustment', id, `${type} ${qty} × ${t.title}`);
    return workflow.submit(ctx, 'stock_adjustment', id);
  });
};
