'use strict';
// Double-entry accounting engine. Every financial event becomes a balanced
// journal entry here. Statements are always derived from these entries.
const db = require('./db');
const audit = require('./audit');
const { bad, conflict, notFound, fromMinor, addDays } = require('./util');

const TYPE_NORMAL = { asset: 'debit', cost_of_sales: 'debit', expense: 'debit', other_expense: 'debit', liability: 'credit', equity: 'credit', revenue: 'credit', other_income: 'credit' };
const PL_TYPES = ['revenue', 'cost_of_sales', 'expense', 'other_income', 'other_expense'];

function acct(systemKey) {
  const a = db.one('SELECT * FROM accounts WHERE system_key=?', systemKey);
  if (!a) throw new Error(`System account '${systemKey}' is missing from the chart of accounts`);
  return a;
}
function acctId(systemKey) { return acct(systemKey).id; }

function periodFor(date) {
  return db.one(`SELECT p.*, f.status AS fy_status, f.name AS fy_name FROM periods p JOIN fiscal_years f ON f.id=p.fiscal_year_id
                 WHERE ? BETWEEN p.start_date AND p.end_date`, date);
}
function assertOpenPeriod(date) {
  const p = periodFor(date);
  if (!p) throw bad(`No financial year is set up for ${date}. Create the financial year in Settings first.`);
  if (p.status === 'closed' || p.fy_status === 'closed') throw bad(`The accounting period ${p.name} is closed. Post in an open period or ask the administrator to reopen it.`);
  return p;
}

// Post a balanced journal entry. lines: [{account_id, debit, credit, memo, ...tags}] in minor units.
function post(ctx, { date, description, source_type, source_id = null, entry_type = 'standard', lines, approved_by = null, is_demo = 0, reversal_of = null, skipPeriodCheck = false }) {
  if (!date || !description || !source_type) throw bad('Journal entry requires date, description and source');
  if (!skipPeriodCheck) assertOpenPeriod(date);
  const clean = [];
  for (const l of lines || []) {
    const debit = Math.round(l.debit || 0), credit = Math.round(l.credit || 0);
    if (debit < 0 || credit < 0) throw bad('Debit and credit amounts cannot be negative');
    if (debit === 0 && credit === 0) continue; // skip empty lines
    if (debit > 0 && credit > 0) throw bad('A journal line cannot have both a debit and a credit');
    const a = db.one('SELECT * FROM accounts WHERE id=?', l.account_id);
    if (!a) throw bad(`Account ${l.account_id} does not exist`);
    if (a.is_header) throw bad(`Account ${a.code} ${a.name} is a header account and cannot be posted to`);
    if (!a.is_active) throw bad(`Account ${a.code} ${a.name} is inactive`);
    clean.push({ ...l, debit, credit });
  }
  if (clean.length < 2) throw bad('A journal entry needs at least two lines');
  const dr = clean.reduce((s, l) => s + l.debit, 0), cr = clean.reduce((s, l) => s + l.credit, 0);
  if (dr !== cr) throw bad(`Journal entry does not balance: debits ${fromMinor(dr).toFixed(2)} ≠ credits ${fromMinor(cr).toFixed(2)}`);
  if (dr === 0) throw bad('Journal entry total cannot be zero');
  if (source_id != null && entry_type !== 'reversal') {
    const dup = db.one('SELECT ref FROM journal_entries WHERE source_type=? AND source_id=? AND reversed_by IS NULL AND entry_type<>?', source_type, source_id, 'reversal');
    if (dup && !['closing'].includes(entry_type)) throw conflict(`This transaction has already been posted (${dup.ref})`);
  }
  return db.tx(() => {
    const ref = db.nextSeq('je', 'JE-', 6);
    const id = db.insert('journal_entries', {
      ref, date, description: String(description).slice(0, 500), source_type, source_id, entry_type, reversal_of,
      total_minor: dr, created_by: ctx && ctx.user ? ctx.user.id : null, approved_by: approved_by || (ctx && ctx.user ? ctx.user.id : null), is_demo: is_demo ? 1 : 0,
    });
    for (const l of clean) {
      db.insert('journal_lines', {
        entry_id: id, account_id: l.account_id, debit: l.debit, credit: l.credit, memo: l.memo ? String(l.memo).slice(0, 300) : null,
        department_id: l.department_id || null, title_id: l.title_id || null, customer_id: l.customer_id || null,
        supplier_id: l.supplier_id || null, author_id: l.author_id || null,
      });
    }
    audit.log(ctx, 'journal.post', 'journal_entry', id, `${ref} ${description} — GHS ${fromMinor(dr).toFixed(2)}`, null, { ref, date, source_type, source_id, total: fromMinor(dr) });
    return { id, ref };
  });
}

// Reverse an entry with an equal and opposite entry (never deletes).
function reverse(ctx, entryId, { date, reason }) {
  const je = db.one('SELECT * FROM journal_entries WHERE id=?', entryId);
  if (!je) throw notFound('Journal entry');
  if (je.reversed_by) throw conflict(`${je.ref} has already been reversed`);
  if (je.entry_type === 'reversal') throw bad('A reversal entry cannot itself be reversed; post a new entry instead');
  if (je.entry_type === 'closing') throw bad('Year-end closing entries cannot be reversed here; reopen the financial year instead');
  const lines = db.all('SELECT * FROM journal_lines WHERE entry_id=?', entryId);
  const rdate = date || je.date;
  return db.tx(() => {
    const r = post(ctx, {
      date: rdate, description: `Reversal of ${je.ref}: ${reason || je.description}`.slice(0, 500), source_type: je.source_type, source_id: je.source_id,
      entry_type: 'reversal', reversal_of: je.id, is_demo: je.is_demo,
      lines: lines.map(l => ({ ...l, debit: l.credit, credit: l.debit, memo: `Reversal: ${l.memo || ''}` })),
    });
    db.run('UPDATE journal_entries SET reversed_by=? WHERE id=?', r.id, je.id);
    audit.log(ctx, 'journal.reverse', 'journal_entry', je.id, `Reversed ${je.ref} with ${r.ref}${reason ? ': ' + reason : ''}`);
    return r;
  });
}

// Sum debits/credits per account for a date range with optional dimension filters.
function balances({ from = null, to = null, department_id = null, title_id = null, excludeClosing = false } = {}) {
  const where = ['1=1'], p = [];
  if (from) { where.push('e.date >= ?'); p.push(from); }
  if (to) { where.push('e.date <= ?'); p.push(to); }
  if (department_id) { where.push('l.department_id = ?'); p.push(department_id); }
  if (title_id) { where.push('l.title_id = ?'); p.push(title_id); }
  if (excludeClosing) where.push("e.entry_type <> 'closing'");
  const rows = db.all(`SELECT l.account_id, SUM(l.debit) d, SUM(l.credit) c FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id
                       WHERE ${where.join(' AND ')} GROUP BY l.account_id`, ...p);
  const map = new Map();
  for (const r of rows) map.set(r.account_id, { debit: r.d || 0, credit: r.c || 0 });
  return map;
}
// Signed balance in the account's normal direction.
function signed(account, b) { if (!b) return 0; return account.normal_balance === 'debit' ? b.debit - b.credit : b.credit - b.debit; }
function accountBalance(accountId, asOf = null, from = null) {
  const r = db.one(`SELECT SUM(l.debit) d, SUM(l.credit) c FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id
                    WHERE l.account_id=? ${asOf ? 'AND e.date<=?' : ''} ${from ? 'AND e.date>=?' : ''}`, ...[accountId, asOf, from].filter(x => x != null));
  const a = db.one('SELECT * FROM accounts WHERE id=?', accountId);
  return signed(a, { debit: r.d || 0, credit: r.c || 0 });
}

// --- Financial year management -----------------------------------------------
function createFiscalYear(ctx, startDate) {
  const start = new Date(startDate + 'T00:00:00Z');
  const end = new Date(Date.UTC(start.getUTCFullYear() + 1, start.getUTCMonth(), 0));
  const endDate = end.toISOString().slice(0, 10);
  const overlap = db.one('SELECT * FROM fiscal_years WHERE NOT (end_date < ? OR start_date > ?)', startDate, endDate);
  if (overlap) throw conflict(`Financial year ${overlap.name} already covers part of this range`);
  return db.tx(() => {
    const name = start.getUTCMonth() === 0 ? `FY${start.getUTCFullYear()}` : `FY${start.getUTCFullYear()}/${String(start.getUTCFullYear() + 1).slice(2)}`;
    const id = db.insert('fiscal_years', { name, start_date: startDate, end_date: endDate });
    for (let i = 0; i < 12; i++) {
      const ps = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1));
      const pe = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i + 1, 0));
      db.insert('periods', { fiscal_year_id: id, name: ps.toLocaleString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }), start_date: ps.toISOString().slice(0, 10), end_date: pe.toISOString().slice(0, 10) });
    }
    audit.log(ctx, 'fiscal_year.create', 'fiscal_year', id, `Created ${name} (${startDate} to ${endDate})`);
    return id;
  });
}
function ensureFiscalYearFor(ctx, date) {
  if (periodFor(date)) return;
  const m = db.getSetting('company.fiscal_year_start_month', 1);
  const d = new Date(date + 'T00:00:00Z');
  let y = d.getUTCFullYear(); if (d.getUTCMonth() + 1 < m) y--;
  createFiscalYear(ctx, `${y}-${String(m).padStart(2, '0')}-01`);
}
function setPeriodStatus(ctx, periodId, status) {
  const p = db.one('SELECT * FROM periods WHERE id=?', periodId);
  if (!p) throw notFound('Period');
  const fy = db.one('SELECT * FROM fiscal_years WHERE id=?', p.fiscal_year_id);
  if (fy.status === 'closed' && status === 'open') throw bad('Reopen the financial year before reopening one of its periods');
  db.run('UPDATE periods SET status=?, closed_by=?, closed_at=? WHERE id=?', status, ctx.user.id, new Date().toISOString(), periodId);
  audit.log(ctx, `period.${status === 'closed' ? 'close' : 'reopen'}`, 'period', periodId, `${status === 'closed' ? 'Closed' : 'Reopened'} period ${p.name}`);
}

// Year-end close: transfer P&L balances to Retained Earnings with a closing entry, then lock the year.
function closeFiscalYear(ctx, fyId) {
  const fy = db.one('SELECT * FROM fiscal_years WHERE id=?', fyId);
  if (!fy) throw notFound('Financial year');
  if (fy.status === 'closed') throw conflict(`${fy.name} is already closed`);
  const pending = pendingCount(fy.start_date, fy.end_date);
  if (pending > 0) throw bad(`${pending} transaction(s) in ${fy.name} are still awaiting approval. Approve or reject them before closing the year.`);
  return db.tx(() => {
    const bal = balances({ from: fy.start_date, to: fy.end_date });
    const lines = []; let net = 0;
    for (const a of db.all(`SELECT * FROM accounts WHERE type IN (${PL_TYPES.map(() => '?').join(',')})`, ...PL_TYPES)) {
      const b = bal.get(a.id); if (!b) continue;
      const diff = b.debit - b.credit; // positive = debit balance
      if (diff === 0) continue;
      lines.push({ account_id: a.id, debit: diff < 0 ? -diff : 0, credit: diff > 0 ? diff : 0, memo: 'Year-end close' });
      net += -diff; // credit balance = profit
    }
    let jeRef = null;
    if (lines.length) {
      lines.push({ account_id: acctId('retained_earnings'), debit: net < 0 ? -net : 0, credit: net > 0 ? net : 0, memo: `Net ${net >= 0 ? 'profit' : 'loss'} for ${fy.name}` });
      const r = post(ctx, { date: fy.end_date, description: `Year-end closing entry ${fy.name}`, source_type: 'year_close', source_id: fy.id, entry_type: 'closing', lines, skipPeriodCheck: true });
      jeRef = r.ref;
    }
    db.run("UPDATE periods SET status='closed', closed_by=?, closed_at=? WHERE fiscal_year_id=?", ctx.user.id, new Date().toISOString(), fy.id);
    db.run("UPDATE fiscal_years SET status='closed', closed_by=?, closed_at=? WHERE id=?", ctx.user.id, new Date().toISOString(), fy.id);
    const nextStart = addDays(fy.end_date, 1);
    if (!periodFor(nextStart)) createFiscalYear(ctx, nextStart);
    audit.log(ctx, 'fiscal_year.close', 'fiscal_year', fy.id, `Closed ${fy.name}; net result GHS ${fromMinor(net).toFixed(2)} transferred to retained earnings${jeRef ? ' (' + jeRef + ')' : ''}`);
    return { net: fromMinor(net), closing_entry: jeRef };
  });
}
function reopenFiscalYear(ctx, fyId) {
  const fy = db.one('SELECT * FROM fiscal_years WHERE id=?', fyId);
  if (!fy || fy.status !== 'closed') throw bad('Financial year is not closed');
  return db.tx(() => {
    const closing = db.one("SELECT * FROM journal_entries WHERE source_type='year_close' AND source_id=? AND reversed_by IS NULL AND entry_type='closing'", fy.id);
    db.run("UPDATE fiscal_years SET status='open' WHERE id=?", fy.id);
    db.run("UPDATE periods SET status='open' WHERE fiscal_year_id=? AND id=(SELECT MAX(id) FROM periods WHERE fiscal_year_id=?)", fy.id, fy.id);
    if (closing) {
      const lines = db.all('SELECT * FROM journal_lines WHERE entry_id=?', closing.id);
      const r = post(ctx, { date: fy.end_date, description: `Reopen ${fy.name}: reverse closing entry ${closing.ref}`, source_type: 'year_reopen', source_id: fy.id, entry_type: 'reversal', reversal_of: closing.id, lines: lines.map(l => ({ account_id: l.account_id, debit: l.credit, credit: l.debit, memo: 'Reverse year-end close' })), skipPeriodCheck: true });
      db.run('UPDATE journal_entries SET reversed_by=? WHERE id=?', r.id, closing.id);
    }
    audit.log(ctx, 'fiscal_year.reopen', 'fiscal_year', fy.id, `Reopened ${fy.name}`);
  });
}

const PENDING_TABLES = ['sales_invoices', 'expenses', 'petty_cash_txns', 'bank_txns', 'customer_receipts', 'supplier_payments', 'print_runs', 'stock_adjustments', 'royalty_payments', 'manual_journals'];
function pendingCount(from, to) {
  let n = 0;
  for (const t of PENDING_TABLES) n += db.one(`SELECT COUNT(*) c FROM ${t} WHERE status='pending' AND date BETWEEN ? AND ?`, from, to).c;
  return n;
}

module.exports = { TYPE_NORMAL, PL_TYPES, acct, acctId, periodFor, assertOpenPeriod, post, reverse, balances, signed, accountBalance, createFiscalYear, ensureFiscalYearFor, setPeriodStatus, closeFiscalYear, reopenFiscalYear, pendingCount, PENDING_TABLES };
