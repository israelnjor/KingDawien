'use strict';
// Authentication endpoints, current-user info, settings and reference data.
const fs = require('fs');
const path = require('path');
const db = require('../db');
const auth = require('../auth');
const audit = require('../audit');
const perms = require('../permissions');
const ledger = require('../ledger');
const { sessionCookie } = require('../server');
const { bad, forbidden, str, int, date, toMinor, fromMinor, AppError, today } = require('../util');

function publicUser(u, eff) {
  return {
    id: u.id, username: u.username, email: u.email, full_name: u.full_name, job_title: u.job_title,
    must_change_password: !!u.must_change_password, totp_enabled: !!u.totp_enabled, last_login: u.last_login,
    permissions: eff ? perms.serialize(eff) : undefined,
  };
}

module.exports = (api) => {
  // ---- Authentication -------------------------------------------------------
  // Shown on the sign-in page. Reveals demo sign-ins only while demonstration data is loaded.
  api.get('/api/public-info', { auth: false }, () => {
    const demo = !!db.getSetting('demo.active', false);
    const out = { company: db.getSetting('company.name'), demo };
    if (demo) {
      out.demo_accounts = db.all("SELECT u.username, r.name role FROM users u JOIN roles r ON r.id=u.role_id WHERE u.is_active=1 AND u.username IN ('admin','fmanager','accountant','cashier','sales','viewer') ORDER BY r.is_super DESC, u.id");
      out.demo_password = 'Demo@2026pass'; // matches seed-demo.js
    }
    return out;
  });
  api.post('/api/auth/login', { auth: false }, (ctx) => {
    const r = auth.attemptLogin(ctx.body.username, ctx.body.password, ctx.ip, ctx.ua);
    ctx.setCookie.push(sessionCookie(r.token, db.getSetting('security.session_absolute_hours', 12) * 3600));
    if (r.needs2fa) return { needs2fa: true };
    audit.log({ user: r.user, ip: ctx.ip }, 'auth.login', 'user', r.user.id, `${r.user.username} signed in`);
    return { user: publicUser(r.user, perms.effective(r.user)) };
  });

  api.post('/api/auth/2fa/verify', { stage: '2fa', auth: true }, (ctx) => {
    const u = ctx.user;
    if (!auth.verifyTotp(u.totp_secret, ctx.body.code)) {
      db.insert('login_history', { user_id: u.id, username: u.username, event: '2fa_failed', ip: ctx.ip });
      const fails = db.one("SELECT COUNT(*) c FROM login_history WHERE user_id=? AND event='2fa_failed' AND ts > datetime('now','-15 minutes')", u.id).c;
      if (fails >= 5) { auth.destroySession(ctx.token); db.run('UPDATE users SET locked_until=? WHERE id=?', new Date(Date.now() + 15 * 60e3).toISOString(), u.id); }
      throw new AppError(401, 'Invalid verification code');
    }
    auth.destroySession(ctx.token);
    const token = auth.createSession(u.id, ctx.ip, ctx.ua, 'full');
    ctx.setCookie.push(sessionCookie(token, db.getSetting('security.session_absolute_hours', 12) * 3600));
    db.run('UPDATE users SET last_login=? WHERE id=?', new Date().toISOString(), u.id);
    db.insert('login_history', { user_id: u.id, username: u.username, event: 'login', ip: ctx.ip, user_agent: ctx.ua, detail: '2FA' });
    audit.log({ user: u, ip: ctx.ip }, 'auth.login', 'user', u.id, `${u.username} signed in (2FA)`);
    return { user: publicUser(u, perms.effective(u)) };
  });

  api.post('/api/auth/logout', { auth: false }, (ctx) => {
    const s = auth.loadSession(ctx.cookies.pha_session);
    if (s && !s.expired) {
      const u = db.one('SELECT * FROM users WHERE id=?', s.user_id);
      db.insert('login_history', { user_id: s.user_id, username: u && u.username, event: 'logout', ip: ctx.ip });
      audit.log({ user: u, ip: ctx.ip }, 'auth.logout', 'user', s.user_id, `${u && u.username} signed out`);
    }
    auth.destroySession(ctx.cookies.pha_session);
    ctx.setCookie.push(sessionCookie('', 0));
  });

  api.get('/api/auth/me', { allowPwChange: true }, (ctx) => ({
    user: publicUser(ctx.user, ctx.eff),
    company: { name: db.getSetting('company.name'), currency: db.getSetting('company.base_currency', 'GHS') },
    demo: db.getSetting('demo.active', false),
    idle_minutes: db.getSetting('security.session_idle_minutes', 15),
    pending_approvals: require('../workflow').pendingList(ctx).filter(p => p.can_approve).length,
  }));

  api.post('/api/auth/change-password', { allowPwChange: true }, (ctx) => {
    const { current_password, new_password } = ctx.body;
    if (!auth.verifyPassword(current_password, ctx.user.password_hash)) throw bad('Current password is incorrect');
    if (current_password === new_password) throw bad('New password must be different from the current password');
    auth.checkPasswordPolicy(new_password, ctx.user.username);
    db.run('UPDATE users SET password_hash=?, must_change_password=0, password_changed_at=? WHERE id=?', auth.hashPassword(new_password), new Date().toISOString(), ctx.user.id);
    db.run('DELETE FROM sessions WHERE user_id=? AND token_hash<>?', ctx.user.id, auth.sha256(ctx.token));
    audit.log(ctx, 'user.change_password', 'user', ctx.user.id, `${ctx.user.username} changed their password`);
  });

  // Forgot password: a one-hour reset link is generated. Without an SMTP server configured
  // the message is written to data/outbox for the administrator to deliver securely.
  api.post('/api/auth/forgot', { auth: false }, (ctx) => {
    const ident = String(ctx.body.username || '').trim();
    const u = db.one('SELECT * FROM users WHERE (username=? OR email=?) AND is_active=1', ident, ident);
    db.insert('login_history', { user_id: u ? u.id : null, username: ident.slice(0, 100), event: 'reset_requested', ip: ctx.ip });
    if (u) {
      const token = auth.createResetToken(u.id);
      const dir = path.join(db.DATA_DIR, 'outbox'); fs.mkdirSync(dir, { recursive: true });
      const msg = `To: ${u.email || u.username}\nSubject: Password reset\n\nA password reset was requested for ${u.username}.\nOpen this link within 1 hour:\n/#/reset?token=${token}\n`;
      fs.writeFileSync(path.join(dir, `reset-${Date.now()}-${u.id}.txt`), msg, { mode: 0o600 });
      audit.log({ username: ident, ip: ctx.ip }, 'auth.reset_requested', 'user', u.id, `Password reset requested for ${u.username}`);
    }
    return { message: 'If the account exists, a reset link has been issued. Contact your administrator if you do not receive it.' };
  });
  api.post('/api/auth/reset', { auth: false }, (ctx) => {
    const userId = auth.consumeResetToken(ctx.body.token);
    const u = db.one('SELECT * FROM users WHERE id=?', userId);
    auth.checkPasswordPolicy(ctx.body.new_password, u.username);
    db.run('UPDATE users SET password_hash=?, must_change_password=0, failed_attempts=0, locked_until=NULL, password_changed_at=? WHERE id=?', auth.hashPassword(ctx.body.new_password), new Date().toISOString(), u.id);
    auth.destroyUserSessions(u.id);
    audit.log({ user: u, ip: ctx.ip }, 'user.password_reset', 'user', u.id, `${u.username} reset their password via reset link`);
  });

  // Two-factor setup for the current user.
  api.post('/api/auth/2fa/setup', (ctx) => {
    const secret = auth.newTotpSecret();
    db.run('UPDATE users SET totp_secret=?, totp_enabled=0 WHERE id=?', secret, ctx.user.id);
    const issuer = encodeURIComponent(db.getSetting('company.name', 'Publishing House'));
    return { secret, otpauth: `otpauth://totp/${issuer}:${encodeURIComponent(ctx.user.username)}?secret=${secret}&issuer=${issuer}&digits=6&period=30` };
  });
  api.post('/api/auth/2fa/enable', (ctx) => {
    const u = db.one('SELECT * FROM users WHERE id=?', ctx.user.id);
    if (!u.totp_secret || !auth.verifyTotp(u.totp_secret, ctx.body.code)) throw bad('The code is not valid. Check your authenticator app time and try again.');
    db.run('UPDATE users SET totp_enabled=1 WHERE id=?', u.id);
    audit.log(ctx, 'user.2fa_enabled', 'user', u.id, `${u.username} enabled two-factor authentication`);
  });
  api.post('/api/auth/2fa/disable', (ctx) => {
    if (!auth.verifyPassword(ctx.body.password, ctx.user.password_hash)) throw bad('Password is incorrect');
    db.run('UPDATE users SET totp_enabled=0, totp_secret=NULL WHERE id=?', ctx.user.id);
    audit.log(ctx, 'user.2fa_disabled', 'user', ctx.user.id, `${ctx.user.username} disabled two-factor authentication`);
  });

  // ---- Reference data used by forms (filtered to what the user may see) ----
  api.get('/api/lookups', (ctx) => {
    const canPayroll = perms.hasScope(ctx, 'payroll');
    const accounts = db.all('SELECT id, code, name, type, is_header, is_active, sensitivity, system_key, parent_id FROM accounts ORDER BY code')
      .filter(a => canPayroll || a.sensitivity !== 'payroll');
    return {
      accounts,
      registers: db.all('SELECT b.id, b.name, b.kind, b.bank_name, b.currency, b.gl_account_id, b.is_active FROM bank_accounts b ORDER BY b.id'),
      departments: db.all('SELECT * FROM departments WHERE is_active=1 ORDER BY name'),
      currencies: db.all('SELECT * FROM currencies WHERE is_active=1 ORDER BY is_base DESC, code'),
      tax_rates: db.all('SELECT * FROM tax_rates WHERE is_active=1 ORDER BY kind, code'),
      channels: db.getSetting('sales.channels', []),
      customers: db.all('SELECT id, name, kind, payment_terms_days, is_demo FROM customers WHERE is_active=1 ORDER BY name'),
      suppliers: db.all('SELECT id, name, payment_terms_days, is_demo FROM suppliers WHERE is_active=1 ORDER BY name'),
      authors: db.all('SELECT id, name, is_demo FROM authors WHERE is_active=1 ORDER BY name'),
      titles: db.all('SELECT id, isbn, title, edition, list_price, qty_on_hand, author_id, department_id, is_demo FROM titles WHERE is_active=1 ORDER BY title').map(t => ({ ...t, list_price: fromMinor(t.list_price) })),
      users: db.all('SELECT id, full_name FROM users WHERE is_active=1 ORDER BY full_name'),
      periods: db.all('SELECT p.*, f.name fy_name FROM periods p JOIN fiscal_years f ON f.id=p.fiscal_year_id ORDER BY p.start_date'),
      fiscal_years: db.all('SELECT * FROM fiscal_years ORDER BY start_date'),
      modules: perms.MODULES, scopes: perms.SCOPES, actions: perms.ACTIONS,
      expense_categories: db.all("SELECT id, code, name FROM accounts WHERE type IN ('expense','cost_of_sales','other_expense') AND is_header=0 AND is_active=1 ORDER BY code").filter(a => canPayroll || !db.one('SELECT 1 FROM accounts WHERE id=? AND sensitivity=?', a.id, 'payroll')),
    };
  });

  // ---- Settings -------------------------------------------------------------
  const EDITABLE = ['company.name', 'company.address', 'company.tin', 'company.phone', 'company.email', 'company.fiscal_year_start_month',
    'security.session_idle_minutes', 'security.session_absolute_hours', 'security.max_failed_logins', 'security.lockout_minutes', 'security.password_min_length',
    'approval.rules', 'approval.allow_self_approval', 'approval.second_approval_above', 'sales.channels', 'pettycash.float'];
  api.get('/api/settings', { perm: ['settings', 'view'] }, () => {
    const out = {};
    for (const k of EDITABLE) out[k] = db.getSetting(k);
    if (out['approval.second_approval_above'] != null) out['approval.second_approval_above'] = fromMinor(out['approval.second_approval_above']);
    if (out['pettycash.float'] != null) out['pettycash.float'] = fromMinor(out['pettycash.float']);
    return out;
  });
  api.put('/api/settings', { perm: ['settings', 'edit'] }, (ctx) => {
    const before = {};
    for (const [k, v0] of Object.entries(ctx.body)) {
      if (!EDITABLE.includes(k)) continue;
      let v = v0;
      if (k === 'approval.second_approval_above' || k === 'pettycash.float') v = v === null || v === '' ? null : toMinor(v, k);
      if (k.startsWith('security.') || k === 'company.fiscal_year_start_month') {
        v = int(v, k, { min: 1 });
        if (k === 'security.password_min_length' && v < 8) throw bad('Minimum password length cannot be below 8');
      }
      before[k] = db.getSetting(k); db.setSetting(k, v);
    }
    audit.log(ctx, 'settings.update', 'settings', null, 'System settings updated', before, ctx.body);
  });

  api.get('/api/currencies', { perm: ['settings', 'view'] }, () => db.all('SELECT * FROM currencies ORDER BY is_base DESC, code'));
  api.post('/api/currencies', { perm: ['settings', 'edit'] }, (ctx) => {
    const b = ctx.body;
    const code = str(b.code, 'Code', { max: 3 }).toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) throw bad('Currency code must be 3 letters');
    const rate = Number(b.rate_to_base); if (!(rate > 0)) throw bad('Exchange rate must be positive');
    if (code === 'GHS') throw bad('The base currency rate is fixed at 1');
    const ex = db.one('SELECT * FROM currencies WHERE code=?', code);
    if (ex) db.run('UPDATE currencies SET name=?, symbol=?, rate_to_base=?, is_active=? WHERE code=?', str(b.name, 'Name'), str(b.symbol, 'Symbol'), rate, b.is_active === false ? 0 : 1, code);
    else db.insert('currencies', { code, name: str(b.name, 'Name'), symbol: str(b.symbol, 'Symbol'), rate_to_base: rate });
    audit.log(ctx, 'currency.save', 'currency', code, `Currency ${code} rate ${rate}`, ex, b);
  });
  api.get('/api/tax-rates', { perm: ['settings', 'view'] }, () => db.all('SELECT * FROM tax_rates ORDER BY kind, code'));
  api.get('/api/departments', { perm: ['settings', 'view'] }, () => db.all('SELECT * FROM departments ORDER BY name'));
  api.post('/api/tax-rates', { perm: ['settings', 'edit'] }, (ctx) => {
    const b = ctx.body;
    const rec = { code: str(b.code, 'Code', { max: 20 }).toUpperCase(), name: str(b.name, 'Name'), rate: Number(b.rate), kind: b.kind, account_id: int(b.account_id, 'Account'), is_active: b.is_active === false ? 0 : 1, notes: str(b.notes, 'Notes', { required: false }) };
    if (!(rec.rate >= 0 && rec.rate <= 100)) throw bad('Rate must be between 0 and 100');
    if (!['output', 'input', 'withholding', 'levy'].includes(rec.kind)) throw bad('Invalid tax kind');
    const ex = b.id ? db.one('SELECT * FROM tax_rates WHERE id=?', b.id) : null;
    if (ex) db.update('tax_rates', ex.id, rec); else db.insert('tax_rates', rec);
    audit.log(ctx, 'tax_rate.save', 'tax_rate', rec.code, `Tax rate ${rec.code} = ${rec.rate}%`, ex, rec);
  });
  api.post('/api/departments', { perm: ['settings', 'edit'] }, (ctx) => {
    const name = str(ctx.body.name, 'Name', { max: 80 });
    if (ctx.body.id) db.update('departments', int(ctx.body.id, 'id'), { name, is_active: ctx.body.is_active === false ? 0 : 1 });
    else db.insert('departments', { name });
    audit.log(ctx, 'department.save', 'department', ctx.body.id || name, `Department ${name} saved`);
  });

  // ---- Financial years and periods ----------------------------------------
  api.get('/api/fiscal-years', { perm: ['settings', 'view'] }, () => db.all('SELECT * FROM fiscal_years ORDER BY start_date DESC').map(fy => ({
    ...fy, periods: db.all('SELECT * FROM periods WHERE fiscal_year_id=? ORDER BY start_date', fy.id),
  })));
  api.post('/api/fiscal-years', { perm: ['settings', 'edit'] }, (ctx) => {
    const sd = date(ctx.body.start_date, 'Start date');
    if (!sd.endsWith('-01')) throw bad('A financial year must start on the first day of a month');
    return { id: ledger.createFiscalYear(ctx, sd) };
  });
  api.post('/api/periods/:id/close', { perm: ['settings', 'approve'] }, (ctx) => {
    const p = db.one('SELECT * FROM periods WHERE id=?', ctx.params.id);
    if (!p) throw bad('Period not found');
    const n = ledger.pendingCount(p.start_date, p.end_date);
    if (n) throw bad(`${n} transaction(s) in ${p.name} are still pending approval`);
    ledger.setPeriodStatus(ctx, p.id, 'closed');
  });
  api.post('/api/periods/:id/reopen', { superOnly: true }, (ctx) => ledger.setPeriodStatus(ctx, +ctx.params.id, 'open'));
  api.post('/api/fiscal-years/:id/close', { superOnly: true }, (ctx) => ledger.closeFiscalYear(ctx, +ctx.params.id));
  api.post('/api/fiscal-years/:id/reopen', { superOnly: true }, (ctx) => ledger.reopenFiscalYear(ctx, +ctx.params.id));
};

module.exports.publicUser = publicUser;
