'use strict';
// Chart of accounts, manual/opening journal entries and general-ledger browsing.
const db = require('../db');
const audit = require('../audit');
const perms = require('../permissions');
const ledger = require('../ledger');
const workflow = require('../workflow');
const { bad, forbidden, notFound, str, int, date, toMinor, fromMinor, oneOf, today } = require('../util');

const TYPES = ['asset', 'liability', 'equity', 'revenue', 'cost_of_sales', 'expense', 'other_income', 'other_expense'];

// Which accounts a user may see figures for.
function visibleAccount(ctx, a) {
  if (a.sensitivity === 'payroll' && !perms.hasScope(ctx, 'payroll')) return false;
  if (a.sensitivity === 'bank' && !perms.hasScope(ctx, 'bank_balances')) return false;
  if (a.sensitivity === 'cash' && !perms.hasScope(ctx, 'cash_balances')) return false;
  return true;
}

workflow.register('journal', {
  table: 'manual_journals', module: 'journal', label: 'Journal entry',
  amount: (d) => d.total,
  describe: (d) => d.description,
  post: (ctx, d) => ledger.post(ctx, {
    date: d.date, description: d.description, source_type: 'manual_journal', source_id: d.id, entry_type: d.entry_type,
    lines: JSON.parse(d.lines_json), approved_by: ctx.user.id, is_demo: d.is_demo,
  }).id,
});

module.exports = (api) => {
  api.get('/api/accounts', { perm: ['accounts', 'view'] }, (ctx) => {
    const asOf = ctx.query.as_of || today();
    const bal = ledger.balances({ to: asOf });
    const rows = db.all('SELECT * FROM accounts ORDER BY code').filter(a => a.sensitivity !== 'payroll' || perms.hasScope(ctx, 'payroll'));
    const byId = new Map(rows.map(a => [a.id, { ...a, balance: ledger.signed(a, bal.get(a.id)) }]));
    // Roll child balances up to headers.
    const sorted = [...byId.values()].sort((a, b) => b.code.length - a.code.length || b.code.localeCompare(a.code));
    for (const a of sorted) if (a.parent_id && byId.has(a.parent_id)) {
      const p = byId.get(a.parent_id);
      p.balance += a.normal_balance === p.normal_balance ? a.balance : -a.balance;
    }
    return [...byId.values()].sort((a, b) => a.code.localeCompare(b.code)).map(a => ({
      ...a, balance: visibleAccount(ctx, a) && (!a.is_header || !['1100'].includes(a.code) || (perms.hasScope(ctx, 'bank_balances') && perms.hasScope(ctx, 'cash_balances'))) ? fromMinor(a.balance) : null,
      has_activity: !!bal.get(a.id),
    }));
  });

  api.post('/api/accounts', { perm: ['accounts', 'create'] }, (ctx) => {
    const b = ctx.body;
    const code = str(b.code, 'Account code', { max: 10 });
    if (!/^\d{3,10}$/.test(code)) throw bad('Account code must be 3–10 digits');
    const type = oneOf(b.type, 'Account type', TYPES);
    const parent = b.parent_id ? db.one('SELECT * FROM accounts WHERE id=?', b.parent_id) : null;
    if (parent && parent.type !== type) throw bad('Account type must match its parent group');
    const rec = {
      code, name: str(b.name, 'Account name', { max: 120 }), type, parent_id: parent ? parent.id : null, is_header: b.is_header ? 1 : 0,
      normal_balance: b.normal_balance || ledger.TYPE_NORMAL[type], subtype: str(b.subtype, 'Subtype', { required: false }),
      cf_category: b.cf_category || (type === 'asset' || type === 'liability' ? 'operating' : type === 'equity' ? 'financing' : 'none'),
      description: str(b.description, 'Description', { required: false }), sensitivity: b.sensitivity || null,
    };
    oneOf(rec.normal_balance, 'Normal balance', ['debit', 'credit']);
    const id = db.insert('accounts', rec);
    audit.log(ctx, 'account.create', 'account', id, `Created account ${code} ${rec.name}`, null, rec);
    return { id };
  });

  api.put('/api/accounts/:id', { perm: ['accounts', 'edit'] }, (ctx) => {
    const a = db.one('SELECT * FROM accounts WHERE id=?', ctx.params.id); if (!a) throw notFound('Account');
    const b = ctx.body; const changes = {};
    if (b.name !== undefined) changes.name = str(b.name, 'Account name', { max: 120 });
    if (b.description !== undefined) changes.description = str(b.description, 'Description', { required: false });
    if (b.subtype !== undefined) changes.subtype = str(b.subtype, 'Subtype', { required: false });
    if (b.cf_category !== undefined) changes.cf_category = oneOf(b.cf_category, 'Cash flow category', ['cash', 'operating', 'investing', 'financing', 'none']);
    if (b.sensitivity !== undefined) changes.sensitivity = b.sensitivity || null;
    const used = db.one('SELECT COUNT(*) c FROM journal_lines WHERE account_id=?', a.id).c;
    if (b.code !== undefined && b.code !== a.code) { if (used) throw bad('The code of an account with postings cannot be changed'); changes.code = str(b.code, 'Code'); }
    if (b.type !== undefined && b.type !== a.type) { if (used) throw bad('The type of an account with postings cannot be changed'); changes.type = oneOf(b.type, 'Type', TYPES); changes.normal_balance = ledger.TYPE_NORMAL[b.type]; }
    if (b.parent_id !== undefined) changes.parent_id = b.parent_id || null;
    if (b.is_active !== undefined) {
      if (!b.is_active && a.system_key) throw bad('System accounts used by automatic postings cannot be deactivated');
      if (!b.is_active && ledger.accountBalance(a.id) !== 0) throw bad('Only accounts with a zero balance can be deactivated');
      changes.is_active = b.is_active ? 1 : 0;
    }
    db.update('accounts', a.id, changes);
    audit.log(ctx, 'account.update', 'account', a.id, `Updated account ${a.code} ${a.name}`, a, changes);
  });

  // ---- Manual & opening-balance journals ------------------------------------
  function parseLines(lines) {
    if (!Array.isArray(lines) || lines.length < 2) throw bad('Enter at least two lines');
    return lines.map((l, i) => {
      const account_id = int(l.account_id, `Line ${i + 1} account`);
      const debit = toMinor(l.debit, `Line ${i + 1} debit`), credit = toMinor(l.credit, `Line ${i + 1} credit`);
      if (debit && credit) throw bad(`Line ${i + 1} has both a debit and a credit`);
      return { account_id, debit, credit, memo: l.memo || null, department_id: l.department_id || null, title_id: l.title_id || null, customer_id: l.customer_id || null, supplier_id: l.supplier_id || null, author_id: l.author_id || null };
    }).filter(l => l.debit || l.credit);
  }

  api.post('/api/journals', { perm: ['journal', 'create'] }, (ctx) => {
    const b = ctx.body;
    const entry_type = oneOf(b.entry_type || 'standard', 'Entry type', ['standard', 'adjustment', 'opening']);
    let lines = parseLines(b.lines);
    const dr = lines.reduce((s, l) => s + l.debit, 0), cr = lines.reduce((s, l) => s + l.credit, 0);
    if (entry_type === 'opening' && b.auto_balance && dr !== cr) {
      const diff = dr - cr; lines.push({ account_id: ledger.acctId('opening_equity'), debit: diff < 0 ? -diff : 0, credit: diff > 0 ? diff : 0, memo: 'Opening balance difference' });
    } else if (dr !== cr) throw bad(`Debits (${fromMinor(dr).toFixed(2)}) must equal credits (${fromMinor(cr).toFixed(2)})`);
    for (const l of lines) {
      const a = db.one('SELECT * FROM accounts WHERE id=?', l.account_id);
      if (!a || a.is_header || !a.is_active) throw bad('Every line must use an active, postable account');
      if (a.system_key && ['ar', 'ap', 'inventory', 'royalties_payable'].includes(a.system_key) && entry_type !== 'opening' && !l.customer_id && !l.supplier_id && !l.title_id && !l.author_id)
        throw bad(`Postings to ${a.name} should come from the relevant module, or be tagged with a customer/supplier/title/author`);
    }
    const d = date(b.date);
    ledger.assertOpenPeriod(d);
    const total = lines.reduce((s, l) => s + l.debit, 0);
    const id = db.insert('manual_journals', {
      ref: db.nextSeq('mj', 'MJ-', 5), date: d, description: str(b.description, 'Description'), entry_type,
      lines_json: JSON.stringify(lines), total, created_by: ctx.user.id, client_key: b.client_key || null,
    });
    audit.log(ctx, 'journal.create', 'journal', id, `Manual journal created (${entry_type}) GHS ${fromMinor(total).toFixed(2)}`, null, { date: d, lines });
    return workflow.submit(ctx, 'journal', id);
  });

  api.get('/api/journals/manual', { perm: ['journal', 'view'] }, () => db.all('SELECT m.*, u.full_name created_by_name FROM manual_journals m LEFT JOIN users u ON u.id=m.created_by ORDER BY m.id DESC LIMIT 500').map(m => ({ ...m, total: fromMinor(m.total), lines: JSON.parse(m.lines_json).map(l => ({ ...l, debit: fromMinor(l.debit), credit: fromMinor(l.credit) })) })));

  // Journal entries list with filters.
  api.get('/api/journal-entries', { perm: ['journal', 'view'] }, (ctx) => {
    const q = ctx.query; const where = ['1=1'], p = [];
    if (q.from) { where.push('e.date>=?'); p.push(q.from); }
    if (q.to) { where.push('e.date<=?'); p.push(q.to); }
    if (q.source) { where.push('e.source_type=?'); p.push(q.source); }
    if (q.search) { where.push('(e.ref LIKE ? OR e.description LIKE ?)'); p.push(`%${q.search}%`, `%${q.search}%`); }
    const rows = db.all(`SELECT e.*, u.full_name created_by_name, a.full_name approved_by_name FROM journal_entries e LEFT JOIN users u ON u.id=e.created_by LEFT JOIN users a ON a.id=e.approved_by WHERE ${where.join(' AND ')} ORDER BY e.date DESC, e.id DESC LIMIT 1000`, ...p);
    return rows.filter(e => entryVisible(ctx, e.id)).map(e => ({ ...e, total: fromMinor(e.total_minor) }));
  });
  function entryVisible(ctx, entryId) {
    return db.all('SELECT a.sensitivity FROM journal_lines l JOIN accounts a ON a.id=l.account_id WHERE l.entry_id=?', entryId).every(a => visibleAccount(ctx, a));
  }
  api.get('/api/journal-entries/:id', { perm: ['journal', 'view'] }, (ctx) => {
    const e = db.one('SELECT e.*, u.full_name created_by_name, a.full_name approved_by_name FROM journal_entries e LEFT JOIN users u ON u.id=e.created_by LEFT JOIN users a ON a.id=e.approved_by WHERE e.id=?', ctx.params.id);
    if (!e) throw notFound('Journal entry');
    if (!entryVisible(ctx, e.id)) throw forbidden('This entry contains restricted accounts');
    const lines = db.all(`SELECT l.*, a.code, a.name account_name, c.name customer, s.name supplier, t.title title, au.name author, d.name department
      FROM journal_lines l JOIN accounts a ON a.id=l.account_id LEFT JOIN customers c ON c.id=l.customer_id LEFT JOIN suppliers s ON s.id=l.supplier_id
      LEFT JOIN titles t ON t.id=l.title_id LEFT JOIN authors au ON au.id=l.author_id LEFT JOIN departments d ON d.id=l.department_id WHERE l.entry_id=? ORDER BY l.id`, e.id);
    return { ...e, total: fromMinor(e.total_minor), lines: lines.map(l => ({ ...l, debit: fromMinor(l.debit), credit: fromMinor(l.credit) })),
      reversal_of_ref: e.reversal_of ? db.one('SELECT ref FROM journal_entries WHERE id=?', e.reversal_of).ref : null,
      reversed_by_ref: e.reversed_by ? db.one('SELECT ref FROM journal_entries WHERE id=?', e.reversed_by).ref : null };
  });

  // Direct reversal of a manual journal entry. Module documents are reversed via their own module.
  api.post('/api/journal-entries/:id/reverse', { perm: ['journal', 'approve'] }, (ctx) => {
    const e = db.one('SELECT * FROM journal_entries WHERE id=?', ctx.params.id); if (!e) throw notFound('Journal entry');
    if (e.source_type === 'manual_journal') return workflow.reverseDoc(ctx, 'journal', e.source_id, ctx.body);
    const map = { sales_invoice: 'sale', expense: 'expense', petty_cash: 'pettycash', bank_txn: 'bank', customer_receipt: 'receipt', supplier_payment: 'supplier_payment', print_run: 'print_run', stock_adjustment: 'stock_adjustment', royalty_payment: 'royalty_payment' };
    if (map[e.source_type]) return workflow.reverseDoc(ctx, map[e.source_type], e.source_id, ctx.body);
    if (!ctx.body.reason) throw bad('A reason is required');
    return ledger.reverse(ctx, e.id, { date: ctx.body.date || today(), reason: ctx.body.reason });
  });

  // Account ledger (running balance).
  api.get('/api/ledger/:accountId', { perm: ['journal', 'view'] }, (ctx) => {
    const a = db.one('SELECT * FROM accounts WHERE id=?', ctx.params.accountId); if (!a) throw notFound('Account');
    if (!visibleAccount(ctx, a)) throw forbidden('This account is restricted');
    const { from, to } = ctx.query;
    const opening = from ? ledger.accountBalance(a.id, require('../util').addDays(from, -1)) : 0;
    const rows = db.all(`SELECT e.id entry_id, e.ref, e.date, e.description, e.source_type, l.debit, l.credit, l.memo, l.cleared_recon_id FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id
      WHERE l.account_id=? ${from ? 'AND e.date>=?' : ''} ${to ? 'AND e.date<=?' : ''} ORDER BY e.date, e.id`, ...[a.id, from, to].filter(Boolean));
    let bal = opening;
    return { account: a, opening: fromMinor(opening), rows: rows.map(r => { bal += a.normal_balance === 'debit' ? r.debit - r.credit : r.credit - r.debit; return { ...r, debit: fromMinor(r.debit), credit: fromMinor(r.credit), balance: fromMinor(bal) }; }), closing: fromMinor(bal) };
  });

  // Generic approval endpoints used by every module.
  api.get('/api/approvals', (ctx) => workflow.pendingList(ctx));
  api.post('/api/approvals/:type/:id/approve', (ctx) => workflow.approve(ctx, ctx.params.type, +ctx.params.id));
  api.post('/api/approvals/:type/:id/reject', (ctx) => workflow.reject(ctx, ctx.params.type, +ctx.params.id, ctx.body.reason));
  api.post('/api/approvals/:type/:id/cancel', (ctx) => workflow.cancel(ctx, ctx.params.type, +ctx.params.id));
  api.post('/api/documents/:type/:id/reverse', (ctx) => workflow.reverseDoc(ctx, ctx.params.type, +ctx.params.id, ctx.body));
};

module.exports.visibleAccount = visibleAccount;
