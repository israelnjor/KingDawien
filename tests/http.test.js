'use strict';
// End-to-end security checks against the real HTTP server.
const test = require('node:test');
const assert = require('node:assert/strict');
const { freshDataDir } = require('./helpers');

freshDataDir('http');
process.env.PHA_ADMIN_PASSWORD = 'FirstBoss2026';
const fs = require('fs');
const app = require('../src/app');
const db = require('../src/db');
const server = require('../src/server');
let srv, base;

test.before(async () => {
  app.init({ quiet: true });
  srv = server.createServer();
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
test.after(() => { srv.close(); const dir = db.DATA_DIR; db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const req = (path, { method = 'GET', body, cookie, csrf = true } = {}) => fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(csrf ? { 'X-PHA-Request': '1' } : {}), ...(cookie ? { cookie } : {}) }, body: body && JSON.stringify(body) });
const login = async (username, password) => { const r = await req('/api/auth/login', { method: 'POST', body: { username, password } }); return { r, cookie: (r.headers.get('set-cookie') || '').split(';')[0], json: await r.json() }; };

test('security headers are sent', async () => {
  const r = await fetch(base + '/');
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('API requires a session', async () => {
  assert.equal((await req('/api/accounts')).status, 401);
});

test('state-changing requests need the anti-CSRF header', async () => {
  const r = await req('/api/auth/login', { method: 'POST', body: { username: 'admin', password: 'FirstBoss2026' }, csrf: false });
  assert.equal(r.status, 403);
});

test('session cookie is HttpOnly and SameSite=Strict; first login forces a password change', async () => {
  const { r, cookie } = await login('admin', 'FirstBoss2026');
  assert.equal(r.status, 200);
  const sc = r.headers.get('set-cookie');
  assert.match(sc, /HttpOnly/i); assert.match(sc, /SameSite=Strict/i);
  assert.equal((await req('/api/accounts', { cookie })).status, 403, 'blocked until the temporary password is changed');
  assert.equal((await req('/api/auth/change-password', { method: 'POST', cookie, body: { current_password: 'FirstBoss2026', new_password: 'short' } })).status, 400);
  const ok = await req('/api/auth/change-password', { method: 'POST', cookie, body: { current_password: 'FirstBoss2026', new_password: 'NewBossPass2026' } });
  assert.equal(ok.status, 200, await ok.text());
  const again = await login('admin', 'NewBossPass2026');
  assert.equal((await req('/api/accounts', { cookie: again.cookie })).status, 200);
  await req('/api/auth/logout', { method: 'POST', cookie: again.cookie });
  assert.equal((await req('/api/accounts', { cookie: again.cookie })).status, 401, 'logout destroys the session');
});

test('repeated failed logins lock the account', async () => {
  for (let i = 0; i < 5; i++) await login('admin', 'wrong-password-' + i);
  const { r, json } = await login('admin', 'NewBossPass2026');
  assert.notEqual(r.status, 200);
  assert.match(json.error, /locked/i);
  db.run("UPDATE users SET locked_until=NULL, failed_attempts=0 WHERE username='admin'");
});

test('two-factor authentication (TOTP) is required once enabled', async () => {
  const auth = require('../src/auth');
  const { cookie } = await login('admin', 'NewBossPass2026');
  const setup = await (await req('/api/auth/2fa/setup', { method: 'POST', cookie })).json();
  const secret = setup.secret;
  const code = auth.totp(secret);
  assert.equal((await req('/api/auth/2fa/enable', { method: 'POST', cookie, body: { code, password: 'NewBossPass2026' } })).status, 200);
  const l = await login('admin', 'NewBossPass2026');
  assert.equal(l.json.needs2fa, true);
  assert.equal((await req('/api/accounts', { cookie: l.cookie })).status, 401, 'password alone is not enough');
  assert.equal((await req('/api/auth/2fa/verify', { method: 'POST', cookie: l.cookie, body: { code: '000000' } })).status, 401);
  const v = await req('/api/auth/2fa/verify', { method: 'POST', cookie: l.cookie, body: { code: auth.totp(secret) } });
  assert.equal(v.status, 200);
  const full = (v.headers.get('set-cookie') || '').split(';')[0] || l.cookie;
  assert.equal((await req('/api/accounts', { cookie: full })).status, 200);
});

test('static files cannot escape the public folder', async () => {
  const r = await fetch(base + '/..%2f..%2fsrc%2fdb.js');
  assert.notEqual(r.status, 200);
  const r2 = await fetch(base + '/../package.json');
  assert.ok(!(await r2.text()).includes('"scripts"'));
});
