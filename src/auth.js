'use strict';
// Authentication: scrypt password hashing, server-side sessions, lockout,
// TOTP two-factor authentication (RFC 6238) and password resets.
const crypto = require('crypto');
const db = require('./db');
const { bad, AppError } = require('./util');

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}
function verifyPassword(pw, stored) {
  try {
    const [alg, N, r, p, salt, hash] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const expected = Buffer.from(hash, 'base64');
    const got = crypto.scryptSync(String(pw), Buffer.from(salt, 'base64'), expected.length, { N: +N, r: +r, p: +p });
    return crypto.timingSafeEqual(expected, got);
  } catch { return false; }
}
// A dummy hash used to keep timing uniform when a username does not exist.
const DUMMY_HASH = hashPassword(crypto.randomBytes(12).toString('hex'));

function checkPasswordPolicy(pw, username) {
  const minLen = db.getSetting('security.password_min_length', 10);
  if (typeof pw !== 'string' || pw.length < minLen) throw bad(`Password must be at least ${minLen} characters`);
  if (pw.length > 200) throw bad('Password is too long');
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw bad('Password must contain both letters and numbers');
  if (username && pw.toLowerCase().includes(String(username).toLowerCase())) throw bad('Password must not contain your username');
}

function generateTempPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  const bytes = crypto.randomBytes(14);
  for (const b of bytes) s += alphabet[b % alphabet.length];
  return s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8, 12) + '9a';
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// --- Sessions ---------------------------------------------------------------
function createSession(userId, ip, ua, stage = 'full') {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  const absHours = db.getSetting('security.session_absolute_hours', 12);
  db.insert('sessions', {
    token_hash: sha256(token), user_id: userId, created_at: now.toISOString(), last_seen: now.toISOString(),
    expires_at: new Date(now.getTime() + absHours * 3600e3).toISOString(), ip, user_agent: (ua || '').slice(0, 300), stage,
  });
  return token;
}
function loadSession(token) {
  if (!token) return null;
  const s = db.one('SELECT * FROM sessions WHERE token_hash=?', sha256(token));
  if (!s) return null;
  const now = Date.now();
  const idleMin = db.getSetting('security.session_idle_minutes', 15);
  if (Date.parse(s.expires_at) < now || Date.parse(s.last_seen) + idleMin * 60e3 < now) {
    db.run('DELETE FROM sessions WHERE token_hash=?', s.token_hash);
    db.insert('login_history', { user_id: s.user_id, event: 'session_timeout', ip: s.ip });
    return { expired: true };
  }
  return s;
}
function touchSession(s) { db.run('UPDATE sessions SET last_seen=? WHERE token_hash=?', new Date().toISOString(), s.token_hash); }
function destroySession(token) { if (token) db.run('DELETE FROM sessions WHERE token_hash=?', sha256(token)); }
function destroyUserSessions(userId) { db.run('DELETE FROM sessions WHERE user_id=?', userId); }

// --- Login ------------------------------------------------------------------
function attemptLogin(identifier, password, ip, ua) {
  const ident = String(identifier || '').trim();
  const user = db.one('SELECT * FROM users WHERE username=? OR email=?', ident, ident);
  const hist = (event, detail) => db.insert('login_history', { user_id: user ? user.id : null, username: ident.slice(0, 100), event, ip, user_agent: (ua || '').slice(0, 300), detail });
  if (!user) { verifyPassword(password, DUMMY_HASH); hist('failed', 'unknown user'); throw new AppError(401, 'Invalid username or password'); }
  if (user.locked_until && Date.parse(user.locked_until) > Date.now()) {
    hist('blocked_locked');
    throw new AppError(423, 'Account temporarily locked after repeated failed sign-in attempts. Try again later or contact the administrator.');
  }
  if (!verifyPassword(password, user.password_hash)) {
    const max = db.getSetting('security.max_failed_logins', 5);
    const fails = user.failed_attempts + 1;
    let locked = null;
    if (fails >= max) locked = new Date(Date.now() + db.getSetting('security.lockout_minutes', 15) * 60e3).toISOString();
    db.run('UPDATE users SET failed_attempts=?, locked_until=? WHERE id=?', locked ? 0 : fails, locked, user.id);
    hist(locked ? 'locked' : 'failed', `attempt ${fails}`);
    throw new AppError(401, 'Invalid username or password');
  }
  if (!user.is_active) { hist('blocked_inactive'); throw new AppError(403, 'This account has been deactivated. Contact the Head Administrator.'); }
  db.run('UPDATE users SET failed_attempts=0, locked_until=NULL WHERE id=?', user.id);
  if (user.totp_enabled) {
    hist('password_ok_2fa_pending');
    return { user, token: createSession(user.id, ip, ua, '2fa'), needs2fa: true };
  }
  db.run('UPDATE users SET last_login=? WHERE id=?', new Date().toISOString(), user.id);
  hist('login');
  return { user, token: createSession(user.id, ip, ua, 'full'), needs2fa: false };
}

// --- TOTP (RFC 6238) ----------------------------------------------------------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const b of buf) { value = (value << 8) | b; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(s) {
  let bits = 0, value = 0; const out = [];
  for (const c of s.replace(/=+$/, '').toUpperCase()) {
    const i = B32.indexOf(c); if (i < 0) continue;
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function totp(secret, t = Date.now(), step = 30) {
  const counter = Math.floor(t / 1000 / step);
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  const code = ((h.readUInt32BE(o) & 0x7fffffff) % 1e6).toString().padStart(6, '0');
  return code;
}
function verifyTotp(secret, code) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return false;
  for (const off of [-1, 0, 1]) if (totp(secret, Date.now() + off * 30000) === c) return true;
  return false;
}
function newTotpSecret() { return base32Encode(crypto.randomBytes(20)); }

// --- Password reset -----------------------------------------------------------
function createResetToken(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.insert('password_resets', { token_hash: sha256(token), user_id: userId, expires_at: new Date(Date.now() + 3600e3).toISOString() });
  return token;
}
function consumeResetToken(token) {
  const r = db.one('SELECT * FROM password_resets WHERE token_hash=?', sha256(String(token || '')));
  if (!r || r.used_at || Date.parse(r.expires_at) < Date.now()) throw bad('This reset link is invalid or has expired');
  db.run('UPDATE password_resets SET used_at=? WHERE token_hash=?', new Date().toISOString(), r.token_hash);
  return r.user_id;
}

module.exports = { hashPassword, verifyPassword, checkPasswordPolicy, generateTempPassword, createSession, loadSession, touchSession, destroySession, destroyUserSessions, attemptLogin, totp, verifyTotp, newTotpSecret, createResetToken, consumeResetToken, sha256 };
