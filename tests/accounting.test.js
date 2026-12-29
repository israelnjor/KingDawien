'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { seeded, acc } = require('./helpers');

let T;
test.before(async () => { T = await seeded('acct'); });
test.after(() => T.cleanup());

const sumJE = (db, id) => db.one('SELECT SUM(debit) d, SUM(credit) c FROM journal_lines WHERE entry_id=?', id);

test('every journal entry in the ledger balances', () => {
  const bad = T.db.all('SELECT entry_id, SUM(debit) d, SUM(credit) c FROM journal_lines GROUP BY entry_id HAVING d <> c');
  assert.equal(bad.length, 0);
  assert.ok(T.db.one('SELECT COUNT(*) c FROM journal_entries').c > 500, 'demo data produced a real ledger');
});

test('financial statements are generated from the ledger and reconcile', async () => {
  const A = T.as('admin');
  const tb = await A.get('/api/reports/tb');
  assert.equal(tb.summary.balanced, true);
  assert.equal(tb.summary.debits, tb.summary.credits);
  const bs = await A.get('/api/reports/bs');
  assert.equal(bs.summary.balanced, true);
  assert.ok(Math.abs(bs.summary.assets - bs.summary.liabilities - bs.summary.equity) < 0.01);
  const yr = new Date().getFullYear();
  for (const q of [{ from: `${yr}-01-01` }, { from: `${yr - 1}-01-01`, to: `${yr - 1}-12-31` }]) {
    const cf = await A.get('/api/reports/cf', q);
    assert.ok(cf.notes.join(' ').includes('reconciles'), `cash flow reconciles for ${JSON.stringify(q)}: ${cf.notes}`);
  }
  for (const id of ['inventory', 'ar', 'ap']) {
    const r = await A.get(`/api/reports/${id}`);
    assert.ok(r.notes.join(' ').includes('✓'), `${id} sub-ledger agrees with control account`);
  }
  // Net profit on the P&L equals the movement in revenue/expense accounts.
  const pl = await A.get('/api/reports/pl', { from: `${yr}-01-01`, compare: 'none' });
  const raw = T.db.one(`SELECT SUM(CASE WHEN a.type IN ('revenue','other_income') THEN l.credit-l.debit ELSE l.debit-l.credit END * CASE WHEN a.type IN ('revenue','other_income') THEN 1 ELSE -1 END) v
    FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id JOIN accounts a ON a.id=l.account_id WHERE a.type IN ('revenue','other_income','cost_of_sales','expense','other_expense') AND e.date>=? AND e.entry_type<>'closing'`, `${yr}-01-01`).v;
  assert.equal(Math.round(pl.summary.net_profit * 100), raw);
});

test('all 20 reports run and export to PDF, Excel and CSV', async () => {
  const A = T.as('admin');
  const cat = await A.get('/api/reports');
  assert.equal(cat.length, 20);
  for (const r of cat) {
    const out = await A.get(`/api/reports/${r.id}`);
    assert.ok(Array.isArray(out.rows) && out.columns.length, r.id);
  }
  const pdf = await A.get('/api/reports/pl/export', { format: 'pdf' });
  assert.equal(pdf.__file.buffer.subarray(0, 5).toString(), '%PDF-');
  const xlsx = await A.get('/api/reports/tb/export', { format: 'xlsx' });
  assert.equal(xlsx.__file.buffer.subarray(0, 2).toString(), 'PK');
  const csv = await A.get('/api/reports/sales/export', { format: 'csv' });
  assert.match(csv.__file.buffer.toString(), /Sales Report/);
});

test('posted ledger lines and the audit log cannot be altered', () => {
  assert.throws(() => T.db.run('UPDATE journal_lines SET debit=debit+1 WHERE id=(SELECT MIN(id) FROM journal_lines)'), /immutable|cannot|posted/i);
  assert.throws(() => T.db.run('DELETE FROM journal_lines WHERE id=(SELECT MIN(id) FROM journal_lines)'), /immutable|cannot|posted/i);
  assert.throws(() => T.db.run('DELETE FROM audit_log'), /append-only/);
  assert.throws(() => T.db.run("UPDATE audit_log SET summary='x'"), /append-only/);
  assert.equal(require('../src/audit').verifyChain().ok, true);
});

test('unbalanced manual journals are refused', async () => {
  await assert.rejects(T.as('admin').post('/api/journals', { date: new Date().toISOString().slice(0, 10), description: 'bad', lines: [{ account_id: acc(T.db, '6100'), debit: 100 }, { account_id: acc(T.db, '1130'), credit: 90 }] }), /must equal/);
});

test('approval workflow: pending items stay out of the ledger until approved, within limits', async () => {
  T.db.setSetting('approval.allow_self_approval', false);
  const today = new Date().toISOString().slice(0, 10);
  const bank = T.db.one("SELECT id FROM bank_accounts WHERE kind='bank' ORDER BY id").id;
  const before = T.db.one('SELECT COUNT(*) c FROM journal_entries').c;
  const r = await T.as('accountant').post('/api/expenses', { date: today, account_id: acc(T.db, '6100'), description: 'Test editing fee', amount: 1200, payment_method: 'bank_transfer', pay_account_id: bank, beneficiary: 'Test editor' });
  assert.equal(r.status, 'pending');
  assert.equal(T.db.one('SELECT COUNT(*) c FROM journal_entries').c, before, 'nothing posted while pending');
  await assert.rejects(T.as('accountant').post(`/api/approvals/expense/${r.id}/approve`), /approval rights|Self-approval|limit/);
  await assert.rejects(T.as('cashier').post(`/api/approvals/expense/${r.id}/approve`), /approval rights|denied|permission/i);
  const ok = await T.as('fmanager').post(`/api/approvals/expense/${r.id}/approve`);
  assert.equal(ok.status, 'posted');
  const s = sumJE(T.db, ok.journal_entry_id); assert.equal(s.d, s.c); assert.equal(s.d, 120000);
  await assert.rejects(T.as('fmanager').post(`/api/approvals/expense/${r.id}/approve`), /already posted/);

  // Above the Finance Manager's GHS 50,000 limit: only a higher authority can approve.
  const big = await T.as('accountant').post('/api/expenses', { date: today, account_id: acc(T.db, '6100'), description: 'Large test item', amount: 60000, payment_method: 'credit', supplier_id: T.db.one('SELECT id FROM suppliers ORDER BY id').id, supplier_invoice_no: 'T-BIG-1' });
  await assert.rejects(T.as('fmanager').post(`/api/approvals/expense/${big.id}/approve`), /exceeds your approval limit/);
  assert.equal((await T.as('admin').post(`/api/approvals/expense/${big.id}/approve`)).status, 'posted');
  T.db.setSetting('approval.allow_self_approval', true);

  // Reversal creates an equal and opposite entry; it cannot be reversed twice.
  const rev = await T.as('admin').post(`/api/documents/expense/${big.id}/reverse`, { reason: 'Test reversal' });
  const orig = T.db.one('SELECT journal_entry_id FROM expenses WHERE id=?', big.id).journal_entry_id;
  const revId = T.db.one('SELECT reversed_by FROM journal_entries WHERE id=?', orig).reversed_by;
  assert.ok(revId, 'reversal linked'); assert.ok(rev);
  const net = T.db.one('SELECT SUM(debit-credit) v FROM journal_lines WHERE entry_id IN (?,?) AND account_id=?', orig, revId, acc(T.db, '6100')).v;
  assert.equal(net, 0);
  await assert.rejects(T.as('admin').post(`/api/documents/expense/${big.id}/reverse`, { reason: 'again' }));
});

test('duplicate supplier invoices are prevented', async () => {
  const sup = T.db.one('SELECT id FROM suppliers ORDER BY id').id;
  const today = new Date().toISOString().slice(0, 10);
  const body = { date: today, account_id: acc(T.db, '6200'), description: 'Flyers', amount: 500, payment_method: 'credit', supplier_id: sup, supplier_invoice_no: 'DUP-001' };
  await T.as('admin').post('/api/expenses', body);
  await assert.rejects(T.as('admin').post('/api/expenses', body), /already|duplicate/i);
});

test('postings into a closed period are refused', async () => {
  const last = new Date().getFullYear() - 1;
  const fy = T.db.one("SELECT * FROM fiscal_years WHERE start_date=?", `${last}-01-01`);
  assert.equal(fy.status, 'closed', 'demo closes the prior year');
  await assert.rejects(T.as('admin').post('/api/journals', { date: `${last}-06-15`, description: 'late', lines: [{ account_id: acc(T.db, '6100'), debit: 10 }, { account_id: acc(T.db, '1130'), credit: 10 }] }), /closed/i);
});

test('stock cannot go negative and inventory value equals the ledger', async () => {
  const t = T.db.one('SELECT * FROM titles ORDER BY qty_on_hand LIMIT 1');
  const cust = T.db.one('SELECT id FROM customers ORDER BY id').id;
  await assert.rejects(T.as('admin').post('/api/sales', { date: new Date().toISOString().slice(0, 10), customer_id: cust, channel: 'Direct book sales', payment_method: 'credit', override_credit_limit: true, lines: [{ title_id: t.id, quantity: t.qty_on_hand + 1, unit_price: 10 }] }), /stock/i);
  const inv = T.db.one('SELECT SUM(stock_value) v FROM titles').v;
  const gl = T.db.one('SELECT SUM(debit-credit) v FROM journal_lines WHERE account_id=?', acc(T.db, '1310')).v;
  assert.equal(inv, gl);
});
