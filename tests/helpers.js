'use strict';
// Each test file runs in its own process with its own throw-away database.
const fs = require('fs');
const os = require('os');
const path = require('path');

function freshDataDir(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `pha-test-${name}-`));
  process.env.PHA_DATA_DIR = dir;
  delete process.env.PHA_DB_FILE;
  return dir;
}

async function seeded(name) {
  const dir = freshDataDir(name);
  const log = console.log; console.log = () => {};
  try { await require('../src/seed-demo').run(); } finally { console.log = log; }
  const db = require('../src/db');
  const { call } = require('../src/server');
  const user = (u) => db.one('SELECT * FROM users WHERE username=?', u);
  const as = (u) => ({
    get: (p, query = {}) => call('GET', p, { user: user(u), query }),
    post: (p, body = {}) => call('POST', p, { user: user(u), body }),
    put: (p, body = {}) => call('PUT', p, { user: user(u), body }),
    del: (p) => call('DELETE', p, { user: user(u) }),
  });
  return { dir, db, call, user, as, cleanup: () => { try { db.close(); } catch { } fs.rmSync(dir, { recursive: true, force: true }); } };
}

const acc = (db, code) => db.one('SELECT id FROM accounts WHERE code=?', code).id;

module.exports = { freshDataDir, seeded, acc };
