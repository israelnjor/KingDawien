'use strict';
// Application bootstrap: database, default configuration, first administrator, routes.
const db = require('./db');
const perms = require('./permissions');
const auth = require('./auth');
const audit = require('./audit');
const coa = require('./coa');
const ledger = require('./ledger');
const server = require('./server');

let initialised = false;
function init({ quiet = false } = {}) {
  db.open();
  if (!initialised) {
    // Module registration order matters: later modules reuse helpers from earlier ones.
    for (const m of ['core', 'users', 'accounts', 'sales', 'expenses', 'cash', 'inventory', 'royalties', 'analytics', 'admin']) require(`./modules/${m}`)(server.api);
    initialised = true;
  }
  db.tx(() => {
    perms.seedRoles();
    coa.seedChart();
    coa.seedConfig();
  });
  const sys = { username: 'system' };
  ledger.ensureFiscalYearFor(sys, new Date().toISOString().slice(0, 10));
  // First run: create the Head Administrator account.
  if (!db.one('SELECT 1 FROM users LIMIT 1')) {
    const role = db.one('SELECT id FROM roles WHERE is_super=1');
    const pw = process.env.PHA_ADMIN_PASSWORD || auth.generateTempPassword();
    auth.checkPasswordPolicy(pw, 'admin');
    const id = db.insert('users', { username: 'admin', email: null, full_name: 'Head Administrator', job_title: 'Head Administrator', role_id: role.id, password_hash: auth.hashPassword(pw), must_change_password: 1 });
    audit.log(sys, 'user.create', 'user', id, 'Initial Head Administrator account created');
    if (!quiet) {
      console.log('\n================================================================');
      console.log(' Head Administrator account created');
      console.log('   username: admin');
      console.log(`   temporary password: ${process.env.PHA_ADMIN_PASSWORD ? '(from PHA_ADMIN_PASSWORD)' : pw}`);
      console.log(' You will be asked to choose a new password at first sign-in.');
      console.log('================================================================\n');
    }
  }
}

function start(port = Number(process.env.PORT || 3000), host = process.env.HOST || '127.0.0.1') {
  init();
  const srv = server.createServer();
  srv.listen(port, host, () => console.log(`Publishing House Accounts running on ${server.TLS ? 'https' : 'http'}://${host}:${port}`));
  // Daily automatic backup.
  const { backupNow } = require('./modules/admin');
  const tick = () => { try { backupNow({ username: 'system' }, 'auto'); } catch (e) { console.error('Automatic backup failed:', e.message); } };
  setTimeout(tick, 60e3).unref();
  setInterval(tick, 24 * 3600e3).unref();
  // Purge expired sessions hourly.
  setInterval(() => db.run('DELETE FROM sessions WHERE expires_at < ?', new Date().toISOString()), 3600e3).unref();
  return srv;
}

module.exports = { init, start };
if (require.main === module) start();
