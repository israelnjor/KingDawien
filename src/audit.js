'use strict';
// Append-only, hash-chained audit trail. Each row's hash covers its content and
// the previous row's hash, so any tampering with stored rows is detectable.
const crypto = require('crypto');
const db = require('./db');

function log(ctx, action, entity, entityId, summary, before, after) {
  const prev = db.one('SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1');
  const prevHash = prev ? prev.hash : 'GENESIS';
  const row = {
    ts: new Date().toISOString(),
    user_id: ctx && ctx.user ? ctx.user.id : null,
    username: ctx && ctx.user ? ctx.user.username : (ctx && ctx.username) || 'system',
    action, entity: entity || null, entity_id: entityId == null ? null : String(entityId),
    summary: summary || null,
    before_json: before === undefined || before === null ? null : JSON.stringify(scrub(before)),
    after_json: after === undefined || after === null ? null : JSON.stringify(scrub(after)),
    ip: (ctx && ctx.ip) || null,
  };
  row.prev_hash = prevHash;
  row.hash = hashRow(row);
  db.insert('audit_log', row);
}

function hashRow(r) {
  const s = [r.prev_hash, r.ts, r.user_id, r.username, r.action, r.entity, r.entity_id, r.summary, r.before_json, r.after_json, r.ip].join('|');
  return crypto.createHash('sha256').update(s).digest('hex');
}

// Never write secrets to the audit trail.
function scrub(o) {
  if (!o || typeof o !== 'object') return o;
  const out = Array.isArray(o) ? [] : {};
  for (const [k, v] of Object.entries(o)) {
    if (/password|secret|token|totp/i.test(k)) continue;
    out[k] = v && typeof v === 'object' ? scrub(v) : v;
  }
  return out;
}

function verifyChain() {
  const rows = db.all('SELECT * FROM audit_log ORDER BY id');
  let prev = 'GENESIS';
  for (const r of rows) {
    if (r.prev_hash !== prev || hashRow(r) !== r.hash) return { ok: false, brokenAt: r.id, total: rows.length };
    prev = r.hash;
  }
  return { ok: true, total: rows.length };
}

module.exports = { log, verifyChain };
