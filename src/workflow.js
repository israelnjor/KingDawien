'use strict';
// Transaction approval workflow. Documents are saved as 'pending' and only
// reach the ledger when approved (or auto-approved within the creator's limit).
const db = require('./db');
const audit = require('./audit');
const perms = require('./permissions');
const ledger = require('./ledger');
const { bad, forbidden, notFound, conflict, fromMinor, date: vdate, today } = require('./util');

const TYPES = {};
// def: { table, module, label, amount(doc), post(ctx, doc) -> jeId, onReverse(ctx, doc), refField }
function register(type, def) { TYPES[type] = { refField: 'ref', ...def }; }
function def(type) { const d = TYPES[type]; if (!d) throw bad(`Unknown document type ${type}`); return d; }
function load(type, id) { const d = def(type); const doc = db.one(`SELECT * FROM ${d.table} WHERE id=?`, id); if (!doc) throw notFound(d.label); return doc; }

function needsApproval(module) { const rules = db.getSetting('approval.rules', {}); return !!rules[module]; }

function canApprove(ctx, type, doc, { forSelf = false } = {}) {
  const d = def(type);
  if (!perms.can(ctx, d.module, 'approve')) return { ok: false, why: 'You do not have approval rights for this module' };
  const amount = d.amount(doc);
  const limit = ctx.eff.approvalLimit;
  if (limit !== null && limit !== undefined && amount > limit) return { ok: false, why: `Amount GHS ${fromMinor(amount).toFixed(2)} exceeds your approval limit of GHS ${fromMinor(limit).toFixed(2)}` };
  if (forSelf || doc.created_by === ctx.user.id) {
    if (!db.getSetting('approval.allow_self_approval', true) && !ctx.eff.isSuper) return { ok: false, why: 'Self-approval is disabled; another authorised person must approve' };
    const second = db.getSetting('approval.second_approval_above', null);
    if (second !== null && amount > second && !ctx.eff.isSuper) return { ok: false, why: `Amounts above GHS ${fromMinor(second).toFixed(2)} need approval by a second person` };
  }
  return { ok: true };
}

// Called right after a document is created.
function submit(ctx, type, id) {
  const d = def(type);
  const doc = load(type, id);
  if (!needsApproval(d.module) || canApprove(ctx, type, doc, { forSelf: true }).ok) return approve(ctx, type, id, { auto: true });
  audit.log(ctx, `${type}.submit`, type, id, `${doc[d.refField]} submitted for approval (GHS ${fromMinor(d.amount(doc)).toFixed(2)})`);
  return { status: 'pending', id };
}

function approve(ctx, type, id, { auto = false } = {}) {
  const d = def(type);
  return db.tx(() => {
    const doc = load(type, id);
    if (doc.status !== 'pending') throw conflict(`This ${d.label.toLowerCase()} is already ${doc.status}`);
    if (!auto) { const c = canApprove(ctx, type, doc); if (!c.ok) throw forbidden(c.why); }
    else if (needsApproval(d.module)) { const c = canApprove(ctx, type, doc, { forSelf: true }); if (!c.ok) throw forbidden(c.why); }
    const jeId = d.post(ctx, doc);
    db.run(`UPDATE ${d.table} SET status='posted', approved_by=?, journal_entry_id=? WHERE id=?`, ctx.user.id, jeId || null, id);
    audit.log(ctx, auto ? `${type}.post` : `${type}.approve`, type, id, `${doc[d.refField]} ${auto ? 'posted' : 'approved and posted'}`, { status: 'pending' }, { status: 'posted', journal_entry_id: jeId });
    return { status: 'posted', id, journal_entry_id: jeId };
  });
}

function reject(ctx, type, id, reason) {
  const d = def(type);
  if (!perms.can(ctx, d.module, 'approve')) throw forbidden('You do not have approval rights for this module');
  if (!reason || !String(reason).trim()) throw bad('Please give a reason for rejecting');
  const doc = load(type, id);
  if (doc.status !== 'pending') throw conflict(`Only pending items can be rejected (this one is ${doc.status})`);
  const hasReason = db.all(`PRAGMA table_info(${d.table})`).some(c => c.name === 'rejected_reason');
  db.run(`UPDATE ${d.table} SET status='rejected'${hasReason ? ', rejected_reason=?' : ''} WHERE id=?`, ...(hasReason ? [String(reason).slice(0, 300), id] : [id]));
  audit.log(ctx, `${type}.reject`, type, id, `${doc[d.refField]} rejected: ${reason}`, { status: 'pending' }, { status: 'rejected' });
  return { status: 'rejected' };
}

// Withdraw (creator) or delete a pending item that never reached the ledger.
function cancel(ctx, type, id) {
  const d = def(type);
  const doc = load(type, id);
  if (doc.status !== 'pending') throw bad('Only pending items can be cancelled; posted items must be reversed');
  if (doc.created_by !== ctx.user.id && !perms.can(ctx, d.module, 'delete')) throw forbidden('You can only cancel items you created');
  db.run(`UPDATE ${d.table} SET status='cancelled' WHERE id=?`, id);
  audit.log(ctx, `${type}.cancel`, type, id, `${doc[d.refField]} cancelled before posting`, doc, { status: 'cancelled' });
  return { status: 'cancelled' };
}

// Reverse a posted document: equal & opposite journal entry + module-specific undo.
function reverseDoc(ctx, type, id, { reason, date } = {}) {
  const d = def(type);
  if (!perms.can(ctx, d.module, 'approve') && !perms.can(ctx, 'journal', 'approve')) throw forbidden('Reversals require approval rights');
  if (!reason || !String(reason).trim()) throw bad('A reason is required for every reversal');
  const rdate = vdate(date || today(), 'reversal date');
  return db.tx(() => {
    const doc = load(type, id);
    if (doc.status !== 'posted') throw conflict(`Only posted items can be reversed (this one is ${doc.status})`);
    if (d.canReverse) d.canReverse(doc);
    let r = null;
    if (doc.journal_entry_id) r = ledger.reverse(ctx, doc.journal_entry_id, { date: rdate, reason });
    if (d.onReverse) d.onReverse(ctx, doc, rdate, r);
    db.run(`UPDATE ${d.table} SET status='reversed' WHERE id=?`, id);
    audit.log(ctx, `${type}.reverse`, type, id, `${doc[d.refField]} reversed: ${reason}`, { status: 'posted' }, { status: 'reversed', reversal: r && r.ref });
    return { status: 'reversed', reversal: r };
  });
}

// All pending items the current user may act on (for the approvals inbox).
function pendingList(ctx) {
  const out = [];
  for (const [type, d] of Object.entries(TYPES)) {
    if (!perms.can(ctx, d.module, 'view') && !perms.can(ctx, d.module, 'approve')) continue;
    for (const doc of db.all(`SELECT * FROM ${d.table} WHERE status='pending' ORDER BY date, id`)) {
      if (!perms.can(ctx, d.module, 'approve') && doc.created_by !== ctx.user.id) continue;
      const creator = db.one('SELECT full_name FROM users WHERE id=?', doc.created_by);
      const c = canApprove(ctx, type, doc);
      out.push({ type, label: d.label, module: d.module, id: doc.id, ref: doc[d.refField], date: doc.date, amount: fromMinor(d.amount(doc)), description: d.describe ? d.describe(doc) : '', created_by: creator ? creator.full_name : '', created_by_id: doc.created_by, can_approve: c.ok, why_not: c.ok ? null : c.why, is_demo: doc.is_demo });
    }
  }
  return out;
}

module.exports = { register, def, submit, approve, reject, cancel, reverseDoc, pendingList, canApprove, needsApproval, TYPES };
