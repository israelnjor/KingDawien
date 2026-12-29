'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { seeded } = require('./helpers');

let T;
test.before(async () => { T = await seeded('perm'); });
test.after(() => T.cleanup());

test('module permissions are enforced by the server', async () => {
  await assert.rejects(T.as('viewer').post('/api/sales', {}), /denied|permission/i);
  await assert.rejects(T.as('sales').get('/api/users'), /denied|permission/i);
  await assert.rejects(T.as('cashier').get('/api/audit'), /denied|permission/i);
  await assert.rejects(T.as('accountant').post('/api/backups'), /denied|permission/i);
  await assert.rejects(T.as('fmanager').post('/api/demo/clear', { password: 'x' }), /Head Administrator|denied/i);
});

test('confidential information is filtered server-side', async () => {
  await assert.rejects(T.as('cashier').get('/api/reports/pl'), /restricted|denied/i);
  await assert.rejects(T.as('accountant').get('/api/reports/monthly'), /restricted/i);
  await assert.rejects(T.as('accountant').get('/api/reports/bva'), /restricted/i);
  await assert.rejects(T.as('accountant').get('/api/projections'), /restricted/i);
  const cat = await T.as('accountant').get('/api/reports');
  assert.equal(cat.find(r => r.id === 'monthly').allowed, false);
  assert.equal(cat.find(r => r.id === 'pl').allowed, true);
  // Payroll accounts are invisible without the payroll scope.
  const accts = await T.as('accountant').get('/api/accounts');
  assert.ok(!accts.some(a => a.sensitivity === 'payroll'));
  const all = await T.as('admin').get('/api/accounts');
  assert.ok(all.some(a => a.sensitivity === 'payroll'));
  // Dashboard KPIs: a sales officer does not receive company-wide profit or bank balances.
  const d = await T.as('sales').get('/api/dashboard');
  const keys = JSON.stringify(d.kpis);
  assert.ok(!/net_profit|bank_balance/.test(keys), keys);
});

test('nobody can elevate their own privileges', async () => {
  const A = T.as('admin');
  // A delegated user administrator (custom role) …
  const role = await A.post('/api/roles', { name: 'HR Administrator', permissions: { dashboard: ['view'], users: ['view', 'create', 'edit'] }, scopes: [] });
  const created = await A.post('/api/users', { username: 'hradmin', full_name: 'HR Admin', role_id: role.id, password: 'Kente2026pass' });
  const hr = T.as('hradmin');
  const me = T.user('hradmin');
  const fm = T.db.one("SELECT id FROM roles WHERE name='Finance Manager'").id;
  const head = T.db.one('SELECT id FROM roles WHERE is_super=1').id;
  await assert.rejects(hr.put(`/api/users/${me.id}`, { role_id: fm }), /own role/);
  await assert.rejects(hr.put(`/api/users/${me.id}/overrides`, { overrides: [{ kind: 'perm', key: 'journal.approve', effect: 'allow' }] }), /own permissions/);
  await assert.rejects(hr.put(`/api/roles/${role.id}`, { name: 'HR Administrator', permissions: { users: ['view', 'create', 'edit', 'delete'] } }), /role you belong to/);
  await assert.rejects(hr.post('/api/roles', { name: 'Sneaky', permissions: { journal: ['approve'] } }), /cannot grant/);
  await assert.rejects(hr.post('/api/users', { username: 'boss2', full_name: 'Boss', role_id: head }), /Head Administrator/);
  await assert.rejects(hr.post('/api/users', { username: 'fm2', full_name: 'FM', role_id: fm }), /cannot grant/);
  await assert.rejects(hr.post(`/api/users/${T.user('admin').id}/status`, { active: false }), /Head Administrator/);
  await assert.rejects(hr.post(`/api/users/${T.user('admin').id}/reset-password`), /Head Administrator/);
  assert.ok(created.temporary_password);
});

test('the last Head Administrator cannot be removed and users cannot deactivate themselves', async () => {
  const A = T.as('admin'); const admin = T.user('admin');
  await assert.rejects(A.post(`/api/users/${admin.id}/status`, { active: false }), /own account/);
  await assert.rejects(A.put(`/api/users/${admin.id}`, { role_id: T.db.one("SELECT id FROM roles WHERE name='Accountant'").id }), /own role/);
});

test('deactivation and per-user deny overrides take effect immediately', async () => {
  const A = T.as('admin'); const fm = T.user('fmanager');
  await A.put(`/api/users/${fm.id}/overrides`, { overrides: [{ kind: 'perm', key: 'reports.view', effect: 'deny' }] });
  await assert.rejects(T.as('fmanager').get('/api/reports'), /denied|permission/i);
  await A.put(`/api/users/${fm.id}/overrides`, { overrides: [] });
  assert.ok((await T.as('fmanager').get('/api/reports')).length);
  const auth = require('../src/auth');
  await A.post(`/api/users/${fm.id}/status`, { active: false });
  assert.equal((() => { try { auth.attemptLogin('fmanager', 'Demo@2026pass', 't', 't'); return true; } catch { return false; } })(), false);
  await A.post(`/api/users/${fm.id}/status`, { active: true });
});

test('demo data can be removed, leaving a clean, balanced ledger', async () => {
  const A = T.as('admin');
  await assert.rejects(A.post('/api/demo/clear', { password: 'wrong' }), /password/);
  await A.post('/api/demo/clear', { password: 'Admin@2026demo' });
  assert.equal(T.db.one('SELECT COUNT(*) c FROM journal_entries WHERE is_demo=1').c, 0);
  const tb = await A.get('/api/reports/tb');
  assert.equal(tb.summary.balanced, true);
  assert.equal(T.db.getSetting('demo.active'), false);
  assert.equal(require('../src/audit').verifyChain().ok, true);
});
