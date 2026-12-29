'use strict';
// User, role and permission administration (Head Administrator control panel).
const db = require('../db');
const auth = require('../auth');
const audit = require('../audit');
const perms = require('../permissions');
const { bad, forbidden, notFound, str, int, toMinor, fromMinor } = require('../util');

const isSuperRole = (roleId) => !!(db.one('SELECT is_super FROM roles WHERE id=?', roleId) || {}).is_super;
function superCount() { return db.one('SELECT COUNT(*) c FROM users u JOIN roles r ON r.id=u.role_id WHERE r.is_super=1 AND u.is_active=1').c; }

// Non-super administrators may only manage ordinary users and may never grant more than they hold.
function guardTarget(ctx, target) {
  if (ctx.eff.isSuper) return;
  if (target && isSuperRole(target.role_id)) throw forbidden('Only the Head Administrator can manage Head Administrator accounts');
}
function guardGrant(ctx, rolePerms, roleScopes) {
  if (ctx.eff.isSuper) return;
  for (const [m, acts] of Object.entries(rolePerms || {})) for (const a of acts) if (!perms.can(ctx, m, a)) throw forbidden(`You cannot grant '${m}.${a}' because you do not hold it yourself`);
  for (const s of roleScopes || []) if (!perms.hasScope(ctx, s)) throw forbidden(`You cannot grant access to '${perms.SCOPES[s]}'`);
}

function userRow(u) {
  const role = db.one('SELECT name, is_super, default_approval_limit FROM roles WHERE id=?', u.role_id);
  const eff = perms.effective(u);
  return {
    id: u.id, username: u.username, email: u.email, full_name: u.full_name, job_title: u.job_title, phone: u.phone,
    role_id: u.role_id, role: role && role.name, is_super: !!(role && role.is_super), is_active: !!u.is_active,
    last_login: u.last_login, created_at: u.created_at, totp_enabled: !!u.totp_enabled, must_change_password: !!u.must_change_password,
    locked: !!(u.locked_until && Date.parse(u.locked_until) > Date.now()),
    approval_limit: u.approval_limit == null ? null : fromMinor(u.approval_limit),
    effective_approval_limit: eff.approvalLimit == null ? null : fromMinor(eff.approvalLimit),
    overrides: db.all('SELECT kind, key, effect FROM user_overrides WHERE user_id=?', u.id),
    effective: perms.serialize(eff),
  };
}

module.exports = (api) => {
  api.get('/api/users', { perm: ['users', 'view'] }, () => {
    const users = db.all('SELECT * FROM users ORDER BY full_name').map(userRow);
    return {
      users,
      stats: {
        total: users.length, active: users.filter(u => u.is_active).length, inactive: users.filter(u => !u.is_active).length,
        locked: users.filter(u => u.locked).length, with_2fa: users.filter(u => u.totp_enabled).length,
        online: db.one("SELECT COUNT(DISTINCT user_id) c FROM sessions WHERE stage='full' AND last_seen > ?", new Date(Date.now() - db.getSetting('security.session_idle_minutes', 15) * 60e3).toISOString()).c,
      },
      recent_logins: db.all("SELECT h.*, u.full_name FROM login_history h LEFT JOIN users u ON u.id=h.user_id ORDER BY h.id DESC LIMIT 100"),
    };
  });

  api.post('/api/users', { perm: ['users', 'create'] }, (ctx) => {
    const b = ctx.body;
    const username = str(b.username, 'Username', { max: 50 });
    if (!/^[A-Za-z0-9._-]{3,50}$/.test(username)) throw bad('Username may contain letters, numbers, dot, dash and underscore (3–50 characters)');
    const email = str(b.email, 'Email', { required: false, max: 120 });
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Email address is not valid');
    const roleId = int(b.role_id, 'Role');
    const role = db.one('SELECT * FROM roles WHERE id=?', roleId); if (!role) throw bad('Role not found');
    if (role.is_super && !ctx.eff.isSuper) throw forbidden('Only the Head Administrator can create another Head Administrator');
    guardGrant(ctx, JSON.parse(role.permissions), JSON.parse(role.scopes));
    const temp = b.password ? String(b.password) : auth.generateTempPassword();
    auth.checkPasswordPolicy(temp, username);
    const id = db.insert('users', {
      username, email, full_name: str(b.full_name, 'Full name', { max: 120 }), job_title: str(b.job_title, 'Job title', { required: false }),
      phone: str(b.phone, 'Phone', { required: false, max: 30 }), role_id: roleId, password_hash: auth.hashPassword(temp), must_change_password: 1,
      approval_limit: b.approval_limit === '' || b.approval_limit == null ? null : toMinor(b.approval_limit, 'Approval limit'), created_by: ctx.user.id,
    });
    audit.log(ctx, 'user.create', 'user', id, `Created user ${username} with role ${role.name}`, null, { username, email, role: role.name });
    return { id, temporary_password: temp };
  });

  api.put('/api/users/:id', { perm: ['users', 'edit'] }, (ctx) => {
    const u = db.one('SELECT * FROM users WHERE id=?', ctx.params.id); if (!u) throw notFound('User');
    guardTarget(ctx, u);
    const b = ctx.body; const before = userRow(u); const changes = {};
    if (b.full_name !== undefined) changes.full_name = str(b.full_name, 'Full name', { max: 120 });
    if (b.email !== undefined) changes.email = str(b.email, 'Email', { required: false, max: 120 });
    if (b.job_title !== undefined) changes.job_title = str(b.job_title, 'Job title', { required: false });
    if (b.phone !== undefined) changes.phone = str(b.phone, 'Phone', { required: false, max: 30 });
    if (b.role_id !== undefined && +b.role_id !== u.role_id) {
      if (u.id === ctx.user.id) throw forbidden('You cannot change your own role');
      const role = db.one('SELECT * FROM roles WHERE id=?', b.role_id); if (!role) throw bad('Role not found');
      if (role.is_super && !ctx.eff.isSuper) throw forbidden('Only the Head Administrator can assign the Head Administrator role');
      if (isSuperRole(u.role_id) && !role.is_super && superCount() <= 1) throw bad('At least one active Head Administrator must remain');
      guardGrant(ctx, JSON.parse(role.permissions), JSON.parse(role.scopes));
      changes.role_id = role.id;
    }
    if (b.approval_limit !== undefined) {
      if (u.id === ctx.user.id && !ctx.eff.isSuper) throw forbidden('You cannot change your own approval limit');
      changes.approval_limit = b.approval_limit === '' || b.approval_limit === null ? null : toMinor(b.approval_limit, 'Approval limit');
    }
    db.update('users', u.id, changes);
    audit.log(ctx, 'user.update', 'user', u.id, `Updated user ${u.username}`, before, userRow(db.one('SELECT * FROM users WHERE id=?', u.id)));
    if (changes.role_id) auth.destroyUserSessions(u.id); // force re-login with new rights
  });

  api.post('/api/users/:id/status', { perm: ['users', 'edit'] }, (ctx) => {
    const u = db.one('SELECT * FROM users WHERE id=?', ctx.params.id); if (!u) throw notFound('User');
    guardTarget(ctx, u);
    if (u.id === ctx.user.id) throw forbidden('You cannot deactivate your own account');
    const active = !!ctx.body.active;
    if (!active && isSuperRole(u.role_id) && superCount() <= 1) throw bad('At least one active Head Administrator must remain');
    db.run('UPDATE users SET is_active=?, deactivated_at=?, failed_attempts=0, locked_until=NULL WHERE id=?', active ? 1 : 0, active ? null : new Date().toISOString(), u.id);
    if (!active) auth.destroyUserSessions(u.id); // revoke access immediately
    audit.log(ctx, active ? 'user.activate' : 'user.deactivate', 'user', u.id, `${active ? 'Activated' : 'Deactivated'} ${u.username}${active ? '' : ' (all sessions revoked)'}`);
  });

  api.post('/api/users/:id/reset-password', { perm: ['users', 'edit'] }, (ctx) => {
    const u = db.one('SELECT * FROM users WHERE id=?', ctx.params.id); if (!u) throw notFound('User');
    guardTarget(ctx, u);
    const temp = auth.generateTempPassword();
    db.run('UPDATE users SET password_hash=?, must_change_password=1, failed_attempts=0, locked_until=NULL WHERE id=?', auth.hashPassword(temp), u.id);
    auth.destroyUserSessions(u.id);
    audit.log(ctx, 'user.reset_password', 'user', u.id, `Reset password for ${u.username} (temporary password issued)`);
    return { temporary_password: temp };
  });
  api.post('/api/users/:id/unlock', { perm: ['users', 'edit'] }, (ctx) => {
    const u = db.one('SELECT * FROM users WHERE id=?', ctx.params.id); if (!u) throw notFound('User');
    guardTarget(ctx, u);
    db.run('UPDATE users SET failed_attempts=0, locked_until=NULL WHERE id=?', u.id);
    audit.log(ctx, 'user.unlock', 'user', u.id, `Unlocked ${u.username}`);
  });
  api.post('/api/users/:id/reset-2fa', { perm: ['users', 'edit'] }, (ctx) => {
    const u = db.one('SELECT * FROM users WHERE id=?', ctx.params.id); if (!u) throw notFound('User');
    guardTarget(ctx, u);
    db.run('UPDATE users SET totp_enabled=0, totp_secret=NULL WHERE id=?', u.id);
    audit.log(ctx, 'user.reset_2fa', 'user', u.id, `Removed two-factor authentication for ${u.username}`);
  });
  api.post('/api/users/:id/revoke-sessions', { perm: ['users', 'edit'] }, (ctx) => {
    const u = db.one('SELECT * FROM users WHERE id=?', ctx.params.id); if (!u) throw notFound('User');
    guardTarget(ctx, u);
    auth.destroyUserSessions(u.id);
    audit.log(ctx, 'user.revoke_sessions', 'user', u.id, `Signed ${u.username} out of all sessions`);
  });

  // Individual permission overrides (grant/deny on top of the role).
  api.put('/api/users/:id/overrides', { perm: ['users', 'edit'] }, (ctx) => {
    const u = db.one('SELECT * FROM users WHERE id=?', ctx.params.id); if (!u) throw notFound('User');
    if (u.id === ctx.user.id) throw forbidden('You cannot change your own permissions');
    guardTarget(ctx, u);
    const list = Array.isArray(ctx.body.overrides) ? ctx.body.overrides : [];
    const clean = [];
    for (const o of list) {
      if (!['perm', 'scope'].includes(o.kind) || !['allow', 'deny'].includes(o.effect)) throw bad('Invalid override');
      if (o.kind === 'perm') { const [m, a] = String(o.key).split('.'); if (!perms.MODULES[m] || !perms.ACTIONS.includes(a)) throw bad(`Unknown permission ${o.key}`); if (o.effect === 'allow' && !ctx.eff.isSuper && !perms.can(ctx, m, a)) throw forbidden(`You cannot grant ${o.key}`); }
      else { if (!perms.SCOPES[o.key]) throw bad(`Unknown scope ${o.key}`); if (o.effect === 'allow' && !perms.hasScope(ctx, o.key)) throw forbidden(`You cannot grant ${o.key}`); }
      clean.push(o);
    }
    const before = db.all('SELECT kind, key, effect FROM user_overrides WHERE user_id=?', u.id);
    db.tx(() => {
      db.run('DELETE FROM user_overrides WHERE user_id=?', u.id);
      for (const o of clean) db.insert('user_overrides', { user_id: u.id, kind: o.kind, key: o.key, effect: o.effect });
    });
    audit.log(ctx, 'user.permissions', 'user', u.id, `Changed individual permissions for ${u.username}`, before, clean);
  });

  // ---- Roles ----------------------------------------------------------------
  api.get('/api/roles', { perm: ['users', 'view'] }, () => db.all('SELECT * FROM roles ORDER BY is_super DESC, id').map(r => ({
    ...r, permissions: JSON.parse(r.permissions), scopes: JSON.parse(r.scopes), is_super: !!r.is_super, is_system: !!r.is_system,
    default_approval_limit: r.default_approval_limit == null ? null : fromMinor(r.default_approval_limit),
    user_count: db.one('SELECT COUNT(*) c FROM users WHERE role_id=?', r.id).c,
  })));
  api.post('/api/roles', { perm: ['users', 'create'] }, (ctx) => saveRole(ctx, null));
  api.put('/api/roles/:id', { perm: ['users', 'edit'] }, (ctx) => saveRole(ctx, +ctx.params.id));
  api.del('/api/roles/:id', { perm: ['users', 'delete'] }, (ctx) => {
    const r = db.one('SELECT * FROM roles WHERE id=?', ctx.params.id); if (!r) throw notFound('Role');
    if (r.is_system) throw bad('Built-in roles cannot be deleted (you can edit them instead)');
    if (db.one('SELECT COUNT(*) c FROM users WHERE role_id=?', r.id).c) throw bad('Reassign the users of this role before deleting it');
    db.run('DELETE FROM roles WHERE id=?', r.id);
    audit.log(ctx, 'role.delete', 'role', r.id, `Deleted role ${r.name}`, r);
  });

  function saveRole(ctx, id) {
    const b = ctx.body;
    const existing = id ? db.one('SELECT * FROM roles WHERE id=?', id) : null;
    if (id && !existing) throw notFound('Role');
    if (existing && existing.is_super) throw forbidden('The Head Administrator role always has full access and cannot be edited');
    if (existing && !ctx.eff.isSuper && ctx.user.role_id === existing.id) throw forbidden('You cannot modify the role you belong to');
    const p = {};
    for (const [m, acts] of Object.entries(b.permissions || {})) {
      if (!perms.MODULES[m]) throw bad(`Unknown module ${m}`);
      p[m] = [...new Set(acts)].filter(a => perms.ACTIONS.includes(a));
    }
    const scopes = (b.scopes || []).filter(s => perms.SCOPES[s]);
    guardGrant(ctx, p, scopes);
    const rec = {
      name: str(b.name, 'Role name', { max: 60 }), description: str(b.description, 'Description', { required: false }),
      permissions: JSON.stringify(p), scopes: JSON.stringify(scopes),
      default_approval_limit: b.default_approval_limit === '' || b.default_approval_limit == null ? null : toMinor(b.default_approval_limit, 'Approval limit'),
    };
    let rid = id;
    if (existing) db.update('roles', id, rec); else rid = db.insert('roles', rec);
    audit.log(ctx, existing ? 'role.update' : 'role.create', 'role', rid, `${existing ? 'Updated' : 'Created'} role ${rec.name}`, existing && { permissions: JSON.parse(existing.permissions), scopes: JSON.parse(existing.scopes) }, { permissions: p, scopes });
    return { id: rid };
  }

  api.get('/api/users/:id/activity', { perm: ['audit', 'view'] }, (ctx) => ({
    actions: db.all('SELECT id, ts, action, entity, entity_id, summary, ip FROM audit_log WHERE user_id=? ORDER BY id DESC LIMIT 300', ctx.params.id),
    logins: db.all('SELECT * FROM login_history WHERE user_id=? ORDER BY id DESC LIMIT 100', ctx.params.id),
  }));
};
