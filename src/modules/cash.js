'use strict';
// Petty cash and banking & cash management (registers, transfers, reconciliation).
const db = require('../db');
const audit = require('../audit');
const perms = require('../permissions');
const ledger = require('../ledger');
const workflow = require('../workflow');
const { registerGl } = require('./sales');
const { bad, forbidden, notFound, str, int, date, toMinor, fromMinor, oneOf, today, addDays } = require('../util');

const pettyReg = () => db.one("SELECT * FROM bank_accounts WHERE kind='petty_cash' ORDER BY id LIMIT 1");
const pettyBalance = (asOf = null) => ledger.accountBalance(pettyReg().gl_account_id, asOf);

workflow.register('pettycash', {
  table: 'petty_cash_txns', module: 'pettycash', label: 'Petty cash voucher', amount: (d) => d.amount,
  describe: (d) => `${d.type}: ${d.description}`,
  post: (ctx, d) => {
    const pc = pettyReg().gl_account_id; const tags = { department_id: d.department_id };
    let lines;
    if (d.type === 'disbursement') {
      const bal = ledger.accountBalance(pc);
      if (d.amount > bal) throw bad(`Insufficient petty cash: balance GHS ${fromMinor(bal).toFixed(2)}, disbursement GHS ${fromMinor(d.amount).toFixed(2)}`);
      lines = [{ account_id: d.account_id, debit: d.amount, memo: `${d.description} – paid to ${d.recipient || ''}`, ...tags }, { account_id: pc, credit: d.amount, memo: d.description, ...tags }];
    } else if (d.type === 'replenishment' || d.type === 'opening') {
      const src = d.source_account_id ? registerGl(d.source_account_id, 'Source account') : ledger.acctId('opening_equity');
      if (d.source_account_id) {
        const r = db.one('SELECT * FROM bank_accounts WHERE id=?', d.source_account_id);
        if (r.kind === 'cash' && ledger.accountBalance(r.gl_account_id) < d.amount) throw bad(`Insufficient funds in ${r.name}`);
      }
      lines = [{ account_id: pc, debit: d.amount, memo: d.description }, { account_id: src, credit: d.amount, memo: d.description }];
    } else throw bad('Unsupported petty cash type');
    return ledger.post(ctx, { date: d.date, description: `Petty cash ${d.ref}: ${d.description}`, source_type: 'petty_cash', source_id: d.id, lines, is_demo: d.is_demo }).id;
  },
});

const BANK_TYPES = ['deposit', 'withdrawal', 'transfer', 'receipt', 'payment', 'charge', 'interest'];
workflow.register('bank', {
  table: 'bank_txns', module: 'banking', label: 'Bank/cash transaction', amount: (d) => d.amount,
  describe: (d) => `${d.type}: ${d.description}`,
  post: (ctx, d) => {
    const reg = db.one('SELECT * FROM bank_accounts WHERE id=?', d.bank_account_id);
    const gl = reg.gl_account_id; let lines;
    const outflow = ['withdrawal', 'payment', 'charge', 'transfer'].includes(d.type);
    if (outflow && ['cash', 'petty_cash'].includes(reg.kind) && ledger.accountBalance(gl) < d.amount) throw bad(`Insufficient funds in ${reg.name}`);
    if (d.type === 'transfer') {
      const to = db.one('SELECT * FROM bank_accounts WHERE id=?', d.to_bank_account_id);
      lines = [{ account_id: to.gl_account_id, debit: d.amount, memo: `Transfer from ${reg.name}` }, { account_id: gl, credit: d.amount, memo: `Transfer to ${to.name}` }];
    } else if (d.type === 'charge') lines = [{ account_id: d.counter_account_id || ledger.acctId('bank_charges'), debit: d.amount, memo: d.description }, { account_id: gl, credit: d.amount, memo: d.description }];
    else if (d.type === 'interest') lines = [{ account_id: gl, debit: d.amount, memo: d.description }, { account_id: d.counter_account_id || ledger.acctId('interest_income'), credit: d.amount, memo: d.description }];
    else if (['deposit', 'receipt'].includes(d.type)) lines = [{ account_id: gl, debit: d.amount, memo: d.description }, { account_id: d.counter_account_id, credit: d.amount, memo: d.description }];
    else lines = [{ account_id: d.counter_account_id, debit: d.amount, memo: d.description }, { account_id: gl, credit: d.amount, memo: d.description }];
    return ledger.post(ctx, { date: d.date, description: `${d.type[0].toUpperCase() + d.type.slice(1)} ${d.ref}: ${d.description}`, source_type: 'bank_txn', source_id: d.id, lines, is_demo: d.is_demo }).id;
  },
});

function regVisible(ctx, r) {
  if (['cash', 'petty_cash'].includes(r.kind)) return perms.hasScope(ctx, 'cash_balances');
  return perms.hasScope(ctx, 'bank_balances');
}

module.exports = (api) => {
  // ---- Petty cash ----
  api.get('/api/pettycash', { perm: ['pettycash', 'view'] }, (ctx) => {
    const reg = pettyReg(); const from = ctx.query.from, to = ctx.query.to || today();
    const canBal = perms.hasScope(ctx, 'cash_balances');
    const opening = from ? pettyBalance(addDays(from, -1)) : 0;
    let bal = opening;
    // Petty cash book: every posting to the petty cash ledger account (vouchers and any expense paid from petty cash).
    const book = db.all(`SELECT e.id entry_id, e.ref je_ref, e.date, e.description, e.source_type, e.source_id, l.debit, l.credit FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id
      WHERE l.account_id=? ${from ? 'AND e.date>=?' : ''} AND e.date<=? ORDER BY e.date, e.id`, ...[reg.gl_account_id, from, to].filter(Boolean)).map(r => {
      bal += r.debit - r.credit;
      const v = r.source_type === 'petty_cash' ? db.one('SELECT ref, recipient, authorized_by, type, attachment_id, account_id FROM petty_cash_txns WHERE id=?', r.source_id) : null;
      return { ...r, voucher: v && v.ref, recipient: v && v.recipient, authorized_by: v && v.authorized_by, type: v ? v.type : r.source_type, received: fromMinor(r.debit), paid: fromMinor(r.credit), balance: canBal ? fromMinor(bal) : null };
    });
    const vouchers = db.all(`SELECT p.*, a.name account_name, u.full_name created_by_name, ap.full_name approved_by_name, at.original_name attachment_name FROM petty_cash_txns p LEFT JOIN accounts a ON a.id=p.account_id
      LEFT JOIN users u ON u.id=p.created_by LEFT JOIN users ap ON ap.id=p.approved_by LEFT JOIN attachments at ON at.id=p.attachment_id ORDER BY p.date DESC, p.id DESC LIMIT 1000`).map(p => ({ ...p, amount: fromMinor(p.amount) }));
    const byCat = db.all(`SELECT a.name category, SUM(p.amount) total, COUNT(*) n FROM petty_cash_txns p JOIN accounts a ON a.id=p.account_id WHERE p.type='disbursement' AND p.status='posted' ${from ? 'AND p.date>=?' : ''} AND p.date<=? GROUP BY a.name ORDER BY total DESC`, ...[from, to].filter(Boolean)).map(r => ({ ...r, total: fromMinor(r.total) }));
    const float = db.getSetting('pettycash.float', 200000);
    const balance = pettyBalance();
    return { register: reg, balance: canBal ? fromMinor(balance) : null, float: fromMinor(float), suggested_replenishment: canBal ? fromMinor(Math.max(0, float - balance)) : null, opening: canBal ? fromMinor(opening) : null, closing: canBal ? fromMinor(bal) : null, book, vouchers, by_category: byCat,
      counts: db.all('SELECT c.*, u.full_name counted_by FROM petty_cash_counts c LEFT JOIN users u ON u.id=c.created_by ORDER BY c.id DESC LIMIT 50').map(c => ({ ...c, counted: fromMinor(c.counted), book_balance: fromMinor(c.book_balance), variance: fromMinor(c.variance) })) };
  });
  api.post('/api/pettycash', { perm: ['pettycash', 'create'] }, (ctx) => {
    const b = ctx.body; const d = date(b.date); ledger.assertOpenPeriod(d);
    const type = oneOf(b.type, 'Type', ['disbursement', 'replenishment', 'opening']);
    const amount = toMinor(b.amount, 'Amount', { allowZero: false });
    const rec = { ref: db.nextSeq('pcv', 'PCV-', 6), date: d, type, amount, description: str(b.description, 'Description'), created_by: ctx.user.id, client_key: b.client_key || null, attachment_id: b.attachment_id || null, department_id: b.department_id || null };
    if (type === 'disbursement') {
      rec.account_id = int(b.account_id, 'Expense category');
      const a = db.one('SELECT * FROM accounts WHERE id=?', rec.account_id);
      if (!a || a.is_header || !['expense', 'cost_of_sales', 'other_expense', 'asset'].includes(a.type)) throw bad('Choose an expense category');
      if (a.sensitivity === 'payroll' && !perms.hasScope(ctx, 'payroll')) throw forbidden('Not authorised for payroll accounts');
      rec.category = a.name; rec.recipient = str(b.recipient, 'Person receiving the money'); rec.authorized_by = str(b.authorized_by, 'Authorised by');
      if (amount > pettyBalance()) throw bad(`Insufficient petty cash. Current balance is GHS ${fromMinor(pettyBalance()).toFixed(2)}.`);
    } else {
      if (!perms.can(ctx, 'pettycash', 'approve') && !perms.can(ctx, 'banking', 'create')) throw forbidden('Only authorised staff can replenish petty cash');
      rec.source_account_id = type === 'opening' && !b.source_account_id ? null : int(b.source_account_id, 'Source account');
      rec.authorized_by = str(b.authorized_by, 'Authorised by', { required: false }) || ctx.user.full_name;
    }
    const id = db.insert('petty_cash_txns', rec);
    audit.log(ctx, 'pettycash.create', 'pettycash', id, `Petty cash ${type}: GHS ${fromMinor(amount).toFixed(2)} – ${rec.description}`);
    return workflow.submit(ctx, 'pettycash', id);
  });
  // Cash count & reconciliation. Any variance is posted to Cash Over/Short with approval rights.
  api.post('/api/pettycash/count', { perm: ['pettycash', 'create'], scope: 'cash_balances' }, (ctx) => {
    const b = ctx.body; const d = date(b.date || today());
    const counted = toMinor(b.counted, 'Counted amount');
    const book = pettyBalance(d); const variance = counted - book;
    let jeId = null;
    if (variance && b.post_variance) {
      if (!perms.can(ctx, 'pettycash', 'approve')) throw forbidden('Posting a cash variance requires approval rights');
      const pc = pettyReg().gl_account_id, os = ledger.acctId('cash_over_short');
      jeId = ledger.post(ctx, { date: d, description: `Petty cash count variance (${variance > 0 ? 'over' : 'short'})`, source_type: 'petty_cash_count', lines: [
        { account_id: variance > 0 ? pc : os, debit: Math.abs(variance), memo: 'Cash count variance' }, { account_id: variance > 0 ? os : pc, credit: Math.abs(variance), memo: 'Cash count variance' }] }).id;
    }
    const id = db.insert('petty_cash_counts', { date: d, counted, book_balance: book, variance, notes: str(b.notes, 'Notes', { required: false }), journal_entry_id: jeId, created_by: ctx.user.id });
    audit.log(ctx, 'pettycash.count', 'petty_cash_count', id, `Petty cash count: counted GHS ${fromMinor(counted).toFixed(2)}, book GHS ${fromMinor(book).toFixed(2)}, variance GHS ${fromMinor(variance).toFixed(2)}`);
    return { id, book_balance: fromMinor(book), variance: fromMinor(variance), posted: !!jeId };
  });

  // ---- Banking & cash ----
  api.get('/api/banking', { perm: ['banking', 'view'] }, (ctx) => {
    const regs = db.all('SELECT b.*, a.code gl_code, a.name gl_name FROM bank_accounts b JOIN accounts a ON a.id=b.gl_account_id ORDER BY b.id').map(r => {
      const vis = regVisible(ctx, r);
      const lastRec = db.one('SELECT statement_date, statement_balance, difference FROM bank_reconciliations WHERE bank_account_id=? ORDER BY statement_date DESC, id DESC LIMIT 1', r.id);
      const uncleared = db.one('SELECT COUNT(*) c FROM journal_lines WHERE account_id=? AND cleared_recon_id IS NULL', r.gl_account_id).c;
      return { ...r, balance: vis ? fromMinor(ledger.accountBalance(r.gl_account_id)) : null, visible: vis, last_reconciled: lastRec, uncleared };
    });
    const visibleGl = regs.filter(r => r.visible).map(r => r.gl_account_id);
    const txns = db.all(`SELECT t.*, b.name account, tb.name to_account, a.name counter_account, u.full_name created_by_name FROM bank_txns t JOIN bank_accounts b ON b.id=t.bank_account_id LEFT JOIN bank_accounts tb ON tb.id=t.to_bank_account_id LEFT JOIN accounts a ON a.id=t.counter_account_id LEFT JOIN users u ON u.id=t.created_by ORDER BY t.date DESC, t.id DESC LIMIT 1000`)
      .filter(t => regs.find(r => r.id === t.bank_account_id && r.visible) || t.created_by === ctx.user.id).map(t => ({ ...t, amount: fromMinor(t.amount) }));
    const totals = { cash: 0, bank: 0 };
    for (const r of regs) if (r.visible) totals[['cash', 'petty_cash'].includes(r.kind) ? 'cash' : 'bank'] += r.balance;
    return { registers: regs, transactions: txns, totals: { cash: perms.hasScope(ctx, 'cash_balances') ? totals.cash : null, bank: perms.hasScope(ctx, 'bank_balances') ? totals.bank : null }, visible_gl: visibleGl };
  });
  api.post('/api/bank-accounts', { perm: ['banking', 'edit'] }, (ctx) => {
    const b = ctx.body;
    const kind = oneOf(b.kind || 'bank', 'Kind', ['bank', 'cash', 'mobile_money']);
    const name = str(b.name, 'Account name', { max: 80 });
    if (b.id) {
      const r = db.one('SELECT * FROM bank_accounts WHERE id=?', b.id); if (!r) throw notFound('Account');
      db.update('bank_accounts', r.id, { name, bank_name: str(b.bank_name, 'Bank', { required: false }), account_number: str(b.account_number, 'Account number', { required: false }), branch: str(b.branch, 'Branch', { required: false }), is_active: b.is_active === false ? 0 : 1 });
      db.run('UPDATE accounts SET name=? WHERE id=?', `${kind === 'bank' ? 'Bank – ' : ''}${name}`, r.gl_account_id);
      audit.log(ctx, 'bank_account.update', 'bank_account', r.id, `Updated ${name}`, r, b);
      return { id: r.id };
    }
    return db.tx(() => {
      const parent = db.one("SELECT id FROM accounts WHERE code='1100'");
      const last = db.one("SELECT MAX(CAST(code AS INTEGER)) m FROM accounts WHERE parent_id=?", parent.id).m;
      const gl = db.insert('accounts', { code: String(Math.min(last + 10, 1199)), name: `${kind === 'bank' ? 'Bank – ' : ''}${name}`, type: 'asset', parent_id: parent.id, normal_balance: 'debit', cf_category: 'cash', sensitivity: kind === 'cash' ? 'cash' : 'bank' });
      const id = db.insert('bank_accounts', { name, bank_name: str(b.bank_name, 'Bank', { required: false }), account_number: str(b.account_number, 'Account number', { required: false }), branch: str(b.branch, 'Branch', { required: false }), currency: b.currency || 'GHS', kind, gl_account_id: gl });
      audit.log(ctx, 'bank_account.create', 'bank_account', id, `Added ${kind} account ${name}`);
      return { id };
    });
  });
  api.post('/api/bank-txns', { perm: ['banking', 'create'] }, (ctx) => {
    const b = ctx.body; const d = date(b.date); ledger.assertOpenPeriod(d);
    const type = oneOf(b.type, 'Transaction type', BANK_TYPES);
    const reg = db.one('SELECT * FROM bank_accounts WHERE id=?', int(b.bank_account_id, 'Account')); if (!reg || !reg.is_active) throw bad('Account not valid');
    const rec = { ref: db.nextSeq('bnk', 'BNK-', 6), date: d, type, bank_account_id: reg.id, amount: toMinor(b.amount, 'Amount', { allowZero: false }), description: str(b.description, 'Description'), payee: str(b.payee, 'Payee', { required: false }), cheque_no: str(b.cheque_no, 'Cheque no.', { required: false, max: 30 }), created_by: ctx.user.id, client_key: b.client_key || null };
    if (type === 'transfer') {
      rec.to_bank_account_id = int(b.to_bank_account_id, 'Destination account');
      if (rec.to_bank_account_id === reg.id) throw bad('Choose two different accounts for a transfer');
      if (!db.one('SELECT 1 FROM bank_accounts WHERE id=? AND is_active=1', rec.to_bank_account_id)) throw bad('Destination account not valid');
    } else if (!['charge', 'interest'].includes(type) || b.counter_account_id) {
      rec.counter_account_id = int(b.counter_account_id, 'Contra account (what is this for?)');
      const a = db.one('SELECT * FROM accounts WHERE id=?', rec.counter_account_id);
      if (!a || a.is_header || !a.is_active) throw bad('Contra account not valid');
      if (a.cf_category === 'cash') throw bad('For movements between cash and bank accounts use "transfer"');
      if (['ar', 'ap'].includes(a.system_key)) throw bad('Use Customer Receipts / Supplier Payments for receivable and payable settlements');
      if (a.sensitivity === 'payroll' && !perms.hasScope(ctx, 'payroll')) throw forbidden('Not authorised for payroll accounts');
    }
    const id = db.insert('bank_txns', rec);
    audit.log(ctx, 'bank.create', 'bank', id, `${type} ${reg.name}: GHS ${fromMinor(rec.amount).toFixed(2)} – ${rec.description}`);
    return workflow.submit(ctx, 'bank', id);
  });

  // ---- Bank reconciliation ----
  api.get('/api/bank-accounts/:id/reconcile', { perm: ['banking', 'view'] }, (ctx) => {
    const r = db.one('SELECT * FROM bank_accounts WHERE id=?', ctx.params.id); if (!r) throw notFound('Account');
    if (!regVisible(ctx, r)) throw forbidden('This account balance is restricted');
    const asOf = ctx.query.as_of || today();
    const lines = db.all('SELECT l.id, e.date, e.ref, e.description, l.debit, l.credit, l.cleared_recon_id FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id WHERE l.account_id=? AND e.date<=? AND l.cleared_recon_id IS NULL ORDER BY e.date, e.id', r.gl_account_id, asOf);
    const cleared = db.one('SELECT COALESCE(SUM(debit-credit),0) b FROM journal_lines WHERE account_id=? AND cleared_recon_id IS NOT NULL', r.gl_account_id).b;
    return { account: r, as_of: asOf, book_balance: fromMinor(ledger.accountBalance(r.gl_account_id, asOf)), cleared_balance: fromMinor(cleared), uncleared: lines.map(l => ({ ...l, debit: fromMinor(l.debit), credit: fromMinor(l.credit) })),
      history: db.all('SELECT c.*, u.full_name by_name FROM bank_reconciliations c LEFT JOIN users u ON u.id=c.created_by WHERE bank_account_id=? ORDER BY id DESC', r.id).map(h => ({ ...h, statement_balance: fromMinor(h.statement_balance), cleared_balance: fromMinor(h.cleared_balance), book_balance: fromMinor(h.book_balance), difference: fromMinor(h.difference) })) };
  });
  api.post('/api/bank-accounts/:id/reconcile', { perm: ['banking', 'edit'] }, (ctx) => {
    const r = db.one('SELECT * FROM bank_accounts WHERE id=?', ctx.params.id); if (!r) throw notFound('Account');
    if (!regVisible(ctx, r)) throw forbidden('This account balance is restricted');
    const b = ctx.body; const sd = date(b.statement_date, 'Statement date');
    const stmt = toMinor(b.statement_balance, 'Statement balance', { allowNegative: true });
    const ids = (b.cleared_line_ids || []).map(Number);
    return db.tx(() => {
      const prevCleared = db.one('SELECT COALESCE(SUM(debit-credit),0) b FROM journal_lines WHERE account_id=? AND cleared_recon_id IS NOT NULL', r.gl_account_id).b;
      let sel = 0;
      for (const id of ids) {
        const l = db.one('SELECT l.*, e.date FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id WHERE l.id=?', id);
        if (!l || l.account_id !== r.gl_account_id || l.cleared_recon_id) throw bad('One of the selected lines is not valid for this account');
        if (l.date > sd) throw bad('Cleared items cannot be dated after the statement date');
        sel += l.debit - l.credit;
      }
      const clearedBal = prevCleared + sel; const diff = stmt - clearedBal;
      if (diff !== 0 && !b.allow_difference) throw bad(`The reconciliation does not balance: difference GHS ${fromMinor(diff).toFixed(2)}. Tick more items, record missing bank charges/interest, or save with a difference.`);
      const recId = db.insert('bank_reconciliations', { bank_account_id: r.id, statement_date: sd, statement_balance: stmt, cleared_balance: clearedBal, book_balance: ledger.accountBalance(r.gl_account_id, sd), difference: diff, status: diff === 0 ? 'completed' : 'unbalanced', notes: str(b.notes, 'Notes', { required: false }), created_by: ctx.user.id });
      for (const id of ids) db.run('UPDATE journal_lines SET cleared_recon_id=? WHERE id=?', recId, id);
      audit.log(ctx, 'bank.reconcile', 'bank_account', r.id, `Reconciled ${r.name} to ${sd}: statement GHS ${fromMinor(stmt).toFixed(2)}, difference GHS ${fromMinor(diff).toFixed(2)}`);
      return { id: recId, difference: fromMinor(diff) };
    });
  });
};
module.exports.pettyBalance = pettyBalance;
