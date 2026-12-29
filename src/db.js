'use strict';
// Database layer: SQLite (built into Node 22) with schema, triggers and helpers.
// All monetary values are stored as INTEGER minor units (pesewas) to avoid
// floating-point errors.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.PHA_DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = process.env.PHA_DB_FILE || path.join(DATA_DIR, 'accounts.db');

let db = null;
let txDepth = 0;

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS currencies (
  code TEXT PRIMARY KEY, name TEXT NOT NULL, symbol TEXT NOT NULL,
  rate_to_base REAL NOT NULL DEFAULT 1, is_base INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS tax_rates (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, rate REAL NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('output','input','withholding','levy')),
  account_id INTEGER REFERENCES accounts(id), is_active INTEGER NOT NULL DEFAULT 1, notes TEXT
);

CREATE TABLE IF NOT EXISTS departments (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, is_active INTEGER NOT NULL DEFAULT 1);

CREATE TABLE IF NOT EXISTS fiscal_years (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')), closed_by INTEGER, closed_at TEXT
);
CREATE TABLE IF NOT EXISTS periods (
  id INTEGER PRIMARY KEY, fiscal_year_id INTEGER NOT NULL REFERENCES fiscal_years(id), name TEXT NOT NULL,
  start_date TEXT NOT NULL, end_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')), closed_by INTEGER, closed_at TEXT
);

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('asset','liability','equity','revenue','cost_of_sales','expense','other_income','other_expense')),
  subtype TEXT, parent_id INTEGER REFERENCES accounts(id), is_header INTEGER NOT NULL DEFAULT 0,
  normal_balance TEXT NOT NULL CHECK (normal_balance IN ('debit','credit')),
  cf_category TEXT NOT NULL DEFAULT 'operating' CHECK (cf_category IN ('cash','operating','investing','financing','none')),
  sensitivity TEXT, system_key TEXT UNIQUE, is_active INTEGER NOT NULL DEFAULT 1, description TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS journal_entries (
  id INTEGER PRIMARY KEY, ref TEXT UNIQUE NOT NULL, date TEXT NOT NULL, description TEXT NOT NULL,
  source_type TEXT NOT NULL, source_id INTEGER, entry_type TEXT NOT NULL DEFAULT 'standard'
    CHECK (entry_type IN ('standard','opening','adjustment','reversal','closing')),
  reversal_of INTEGER REFERENCES journal_entries(id), reversed_by INTEGER REFERENCES journal_entries(id),
  total_minor INTEGER NOT NULL, created_by INTEGER, approved_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), is_demo INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_je_date ON journal_entries(date);
CREATE INDEX IF NOT EXISTS ix_je_source ON journal_entries(source_type, source_id);

CREATE TABLE IF NOT EXISTS journal_lines (
  id INTEGER PRIMARY KEY, entry_id INTEGER NOT NULL REFERENCES journal_entries(id),
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  debit INTEGER NOT NULL DEFAULT 0 CHECK (debit >= 0), credit INTEGER NOT NULL DEFAULT 0 CHECK (credit >= 0),
  memo TEXT, department_id INTEGER, title_id INTEGER, customer_id INTEGER, supplier_id INTEGER, author_id INTEGER,
  cleared_recon_id INTEGER,
  CHECK ((debit = 0) <> (credit = 0))
);
CREATE INDEX IF NOT EXISTS ix_jl_entry ON journal_lines(entry_id);
CREATE INDEX IF NOT EXISTS ix_jl_account ON journal_lines(account_id);

-- Posted ledger data is immutable. Only the reversal link and bank-clearing flag may change.
CREATE TRIGGER IF NOT EXISTS trg_je_no_delete BEFORE DELETE ON journal_entries
  WHEN (SELECT value FROM settings WHERE key='__purge_mode') IS NOT '1'
  BEGIN SELECT RAISE(ABORT, 'Posted journal entries cannot be deleted; use a reversal entry'); END;
CREATE TRIGGER IF NOT EXISTS trg_je_no_update BEFORE UPDATE OF date, description, total_minor, entry_type, source_type, source_id ON journal_entries
  BEGIN SELECT RAISE(ABORT, 'Posted journal entries cannot be edited; use a reversal entry'); END;
CREATE TRIGGER IF NOT EXISTS trg_jl_no_delete BEFORE DELETE ON journal_lines
  WHEN (SELECT value FROM settings WHERE key='__purge_mode') IS NOT '1'
  BEGIN SELECT RAISE(ABORT, 'Posted journal lines cannot be deleted'); END;
CREATE TRIGGER IF NOT EXISTS trg_jl_no_update BEFORE UPDATE OF entry_id, account_id, debit, credit ON journal_lines
  BEGIN SELECT RAISE(ABORT, 'Posted journal lines cannot be edited'); END;

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT, contact TEXT, phone TEXT, email TEXT, address TEXT,
  tin TEXT, credit_limit INTEGER NOT NULL DEFAULT 0, payment_terms_days INTEGER NOT NULL DEFAULT 30,
  assigned_user_id INTEGER, is_active INTEGER NOT NULL DEFAULT 1, is_demo INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT, contact TEXT, phone TEXT, email TEXT, address TEXT,
  tin TEXT, payment_terms_days INTEGER NOT NULL DEFAULT 30, is_active INTEGER NOT NULL DEFAULT 1, is_demo INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS authors (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT, email TEXT, address TEXT, tin TEXT, bank_details TEXT,
  is_active INTEGER NOT NULL DEFAULT 1, is_demo INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS titles (
  id INTEGER PRIMARY KEY, isbn TEXT UNIQUE, title TEXT NOT NULL, edition TEXT, author_id INTEGER REFERENCES authors(id),
  department_id INTEGER REFERENCES departments(id), category TEXT, list_price INTEGER NOT NULL DEFAULT 0,
  avg_cost INTEGER NOT NULL DEFAULT 0, stock_value INTEGER NOT NULL DEFAULT 0, qty_on_hand INTEGER NOT NULL DEFAULT 0, reorder_level INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1, is_demo INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS print_runs (
  id INTEGER PRIMARY KEY, ref TEXT UNIQUE NOT NULL, date TEXT NOT NULL, title_id INTEGER NOT NULL REFERENCES titles(id),
  supplier_id INTEGER REFERENCES suppliers(id), quantity INTEGER NOT NULL CHECK (quantity > 0),
  printing_cost INTEGER NOT NULL DEFAULT 0, other_cost INTEGER NOT NULL DEFAULT 0, edition TEXT,
  payment_method TEXT NOT NULL, pay_account_id INTEGER, due_date TEXT, amount_paid INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending', notes TEXT, journal_entry_id INTEGER, client_key TEXT UNIQUE,
  created_by INTEGER, approved_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), is_demo INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS inventory_movements (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, title_id INTEGER NOT NULL REFERENCES titles(id),
  type TEXT NOT NULL CHECK (type IN ('opening','receipt','sale','complimentary','damaged','return','adjustment','reversal')),
  qty INTEGER NOT NULL, unit_cost INTEGER NOT NULL, total_cost INTEGER NOT NULL,
  source_type TEXT, source_id INTEGER, ref TEXT, notes TEXT, journal_entry_id INTEGER,
  created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), is_demo INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_inv_title ON inventory_movements(title_id, date);

CREATE TABLE IF NOT EXISTS stock_adjustments (
  id INTEGER PRIMARY KEY, ref TEXT UNIQUE NOT NULL, date TEXT NOT NULL, title_id INTEGER NOT NULL REFERENCES titles(id),
  type TEXT NOT NULL CHECK (type IN ('complimentary','damaged','return','opening','adjustment')),
  qty INTEGER NOT NULL, unit_cost INTEGER, reason TEXT, status TEXT NOT NULL DEFAULT 'pending',
  journal_entry_id INTEGER, client_key TEXT UNIQUE, created_by INTEGER, approved_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), is_demo INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sales_invoices (
  id INTEGER PRIMARY KEY, invoice_no TEXT UNIQUE NOT NULL, date TEXT NOT NULL, due_date TEXT,
  customer_id INTEGER NOT NULL REFERENCES customers(id), channel TEXT NOT NULL, salesperson TEXT,
  payment_method TEXT NOT NULL, deposit_account_id INTEGER, currency TEXT NOT NULL DEFAULT 'GHS', fx_rate REAL NOT NULL DEFAULT 1,
  subtotal INTEGER NOT NULL, discount INTEGER NOT NULL DEFAULT 0, tax INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL,
  amount_paid INTEGER NOT NULL DEFAULT 0, cogs INTEGER NOT NULL DEFAULT 0, tax_code TEXT, department_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending', notes TEXT, journal_entry_id INTEGER, client_key TEXT UNIQUE,
  created_by INTEGER, approved_by INTEGER, rejected_reason TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  is_demo INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_si_date ON sales_invoices(date);

CREATE TABLE IF NOT EXISTS sales_lines (
  id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES sales_invoices(id),
  line_type TEXT NOT NULL CHECK (line_type IN ('title','service')), title_id INTEGER REFERENCES titles(id),
  description TEXT, revenue_account_id INTEGER NOT NULL REFERENCES accounts(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0), unit_price INTEGER NOT NULL, discount INTEGER NOT NULL DEFAULT 0,
  line_total INTEGER NOT NULL, unit_cost INTEGER NOT NULL DEFAULT 0, royalty_accrued INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS customer_receipts (
  id INTEGER PRIMARY KEY, ref TEXT UNIQUE NOT NULL, date TEXT NOT NULL, customer_id INTEGER NOT NULL REFERENCES customers(id),
  invoice_id INTEGER REFERENCES sales_invoices(id), amount INTEGER NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL, deposit_account_id INTEGER NOT NULL, notes TEXT, allocations TEXT, status TEXT NOT NULL DEFAULT 'pending',
  journal_entry_id INTEGER, client_key TEXT UNIQUE, created_by INTEGER, approved_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), is_demo INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY, ref TEXT UNIQUE NOT NULL, date TEXT NOT NULL, account_id INTEGER NOT NULL REFERENCES accounts(id),
  category TEXT, description TEXT NOT NULL, supplier_id INTEGER REFERENCES suppliers(id), beneficiary TEXT,
  supplier_invoice_no TEXT, currency TEXT NOT NULL DEFAULT 'GHS', fx_rate REAL NOT NULL DEFAULT 1,
  amount INTEGER NOT NULL CHECK (amount > 0), input_tax INTEGER NOT NULL DEFAULT 0, wht INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL, payment_method TEXT NOT NULL, pay_account_id INTEGER, due_date TEXT,
  amount_paid INTEGER NOT NULL DEFAULT 0, responsible TEXT, department_id INTEGER, attachment_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending', journal_entry_id INTEGER, client_key TEXT UNIQUE,
  created_by INTEGER, approved_by INTEGER, rejected_reason TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  is_demo INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_exp_date ON expenses(date);

CREATE TABLE IF NOT EXISTS supplier_payments (
  id INTEGER PRIMARY KEY, ref TEXT UNIQUE NOT NULL, date TEXT NOT NULL, supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  bill_type TEXT CHECK (bill_type IN ('expense','print_run')), bill_id INTEGER, amount INTEGER NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL, pay_account_id INTEGER NOT NULL, notes TEXT, allocations TEXT, status TEXT NOT NULL DEFAULT 'pending',
  journal_entry_id INTEGER, client_key TEXT UNIQUE, created_by INTEGER, approved_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), is_demo INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS petty_cash_txns (
  id INTEGER PRIMARY KEY, ref TEXT UNIQUE NOT NULL, date TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('opening','replenishment','disbursement','adjustment')),
  amount INTEGER NOT NULL CHECK (amount > 0), description TEXT NOT NULL, account_id INTEGER, source_account_id INTEGER,
  category TEXT, recipient TEXT, authorized_by TEXT, attachment_id INTEGER, department_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending', journal_entry_id INTEGER, client_key TEXT UNIQUE,
  created_by INTEGER, approved_by INTEGER, rejected_reason TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  is_demo INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS petty_cash_counts (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, counted INTEGER NOT NULL, book_balance INTEGER NOT NULL,
  variance INTEGER NOT NULL, notes TEXT, journal_entry_id INTEGER, created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), is_demo INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS bank_accounts (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, bank_name TEXT, account_number TEXT, branch TEXT,
  currency TEXT NOT NULL DEFAULT 'GHS', kind TEXT NOT NULL DEFAULT 'bank' CHECK (kind IN ('bank','cash','mobile_money','petty_cash')),
  gl_account_id INTEGER UNIQUE NOT NULL REFERENCES accounts(id), is_active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS bank_txns (
  id INTEGER PRIMARY KEY, ref TEXT UNIQUE NOT NULL, date TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('deposit','withdrawal','transfer','receipt','payment','charge','interest')),
  bank_account_id INTEGER NOT NULL REFERENCES bank_accounts(id), to_bank_account_id INTEGER REFERENCES bank_accounts(id),
  counter_account_id INTEGER REFERENCES accounts(id), amount INTEGER NOT NULL CHECK (amount > 0),
  description TEXT NOT NULL, payee TEXT, cheque_no TEXT, status TEXT NOT NULL DEFAULT 'pending',
  journal_entry_id INTEGER, client_key TEXT UNIQUE, created_by INTEGER, approved_by INTEGER, rejected_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), is_demo INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bank_reconciliations (
  id INTEGER PRIMARY KEY, bank_account_id INTEGER NOT NULL REFERENCES bank_accounts(id), statement_date TEXT NOT NULL,
  statement_balance INTEGER NOT NULL, cleared_balance INTEGER NOT NULL, book_balance INTEGER NOT NULL,
  difference INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'completed', notes TEXT, created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS royalty_agreements (
  id INTEGER PRIMARY KEY, author_id INTEGER NOT NULL REFERENCES authors(id), title_id INTEGER NOT NULL REFERENCES titles(id),
  basis TEXT NOT NULL CHECK (basis IN ('list_price','net_receipts','fixed_per_unit')),
  rate REAL NOT NULL DEFAULT 0, fixed_amount INTEGER NOT NULL DEFAULT 0, advance INTEGER NOT NULL DEFAULT 0,
  advance_recouped INTEGER NOT NULL DEFAULT 0, start_date TEXT NOT NULL, end_date TEXT, terms TEXT,
  is_active INTEGER NOT NULL DEFAULT 1, is_demo INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS royalty_runs (
  id INTEGER PRIMARY KEY, ref TEXT UNIQUE NOT NULL, period_start TEXT NOT NULL, period_end TEXT NOT NULL, date TEXT NOT NULL,
  total INTEGER NOT NULL, journal_entry_id INTEGER, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  is_demo INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS royalty_accruals (
  id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES royalty_runs(id), agreement_id INTEGER NOT NULL REFERENCES royalty_agreements(id),
  author_id INTEGER NOT NULL, title_id INTEGER NOT NULL, units INTEGER NOT NULL, base_amount INTEGER NOT NULL,
  royalty INTEGER NOT NULL, advance_recouped INTEGER NOT NULL DEFAULT 0, payable INTEGER NOT NULL, is_demo INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS royalty_payments (
  id INTEGER PRIMARY KEY, ref TEXT UNIQUE NOT NULL, date TEXT NOT NULL, author_id INTEGER NOT NULL REFERENCES authors(id),
  kind TEXT NOT NULL DEFAULT 'payment' CHECK (kind IN ('payment','advance')), agreement_id INTEGER,
  gross INTEGER NOT NULL CHECK (gross > 0), wht INTEGER NOT NULL DEFAULT 0, net INTEGER NOT NULL,
  pay_account_id INTEGER NOT NULL, notes TEXT, status TEXT NOT NULL DEFAULT 'pending', journal_entry_id INTEGER,
  client_key TEXT UNIQUE, created_by INTEGER, approved_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  is_demo INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS manual_journals (
  id INTEGER PRIMARY KEY, ref TEXT UNIQUE NOT NULL, date TEXT NOT NULL, description TEXT NOT NULL,
  entry_type TEXT NOT NULL DEFAULT 'standard', lines_json TEXT NOT NULL, total INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', journal_entry_id INTEGER, client_key TEXT UNIQUE,
  created_by INTEGER, approved_by INTEGER, rejected_reason TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  is_demo INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS budgets (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, fiscal_year_id INTEGER REFERENCES fiscal_years(id),
  kind TEXT NOT NULL DEFAULT 'budget' CHECK (kind IN ('budget','forecast')),
  scenario TEXT NOT NULL DEFAULT 'realistic' CHECK (scenario IN ('optimistic','realistic','conservative')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','archived')), notes TEXT,
  created_by INTEGER, approved_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), is_demo INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS budget_lines (
  id INTEGER PRIMARY KEY, budget_id INTEGER NOT NULL REFERENCES budgets(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES accounts(id), title_id INTEGER REFERENCES titles(id),
  month TEXT NOT NULL, amount INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_bl_budget ON budget_lines(budget_id, month);

-- Security
CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, description TEXT, is_system INTEGER NOT NULL DEFAULT 0,
  is_super INTEGER NOT NULL DEFAULT 0, permissions TEXT NOT NULL DEFAULT '{}', scopes TEXT NOT NULL DEFAULT '[]',
  default_approval_limit INTEGER
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE, email TEXT UNIQUE COLLATE NOCASE,
  full_name TEXT NOT NULL, job_title TEXT, phone TEXT, role_id INTEGER NOT NULL REFERENCES roles(id),
  password_hash TEXT NOT NULL, must_change_password INTEGER NOT NULL DEFAULT 1, is_active INTEGER NOT NULL DEFAULT 1,
  totp_secret TEXT, totp_enabled INTEGER NOT NULL DEFAULT 0, failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT, last_login TEXT, approval_limit INTEGER, password_changed_at TEXT,
  created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), deactivated_at TEXT
);
CREATE TABLE IF NOT EXISTS user_overrides (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), kind TEXT NOT NULL CHECK (kind IN ('perm','scope')),
  key TEXT NOT NULL, effect TEXT NOT NULL CHECK (effect IN ('allow','deny')), UNIQUE (user_id, kind, key)
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), created_at TEXT NOT NULL,
  last_seen TEXT NOT NULL, expires_at TEXT NOT NULL, ip TEXT, user_agent TEXT, stage TEXT NOT NULL DEFAULT 'full'
);
CREATE TABLE IF NOT EXISTS login_history (
  id INTEGER PRIMARY KEY, ts TEXT NOT NULL DEFAULT (datetime('now')), user_id INTEGER, username TEXT,
  event TEXT NOT NULL, ip TEXT, user_agent TEXT, detail TEXT
);
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at TEXT NOT NULL,
  used_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY, ts TEXT NOT NULL, user_id INTEGER, username TEXT, action TEXT NOT NULL,
  entity TEXT, entity_id TEXT, summary TEXT, before_json TEXT, after_json TEXT, ip TEXT,
  prev_hash TEXT NOT NULL, hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_audit_user ON audit_log(user_id, ts);
CREATE TRIGGER IF NOT EXISTS trg_audit_no_update BEFORE UPDATE ON audit_log
  BEGIN SELECT RAISE(ABORT, 'Audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_audit_no_delete BEFORE DELETE ON audit_log
  BEGIN SELECT RAISE(ABORT, 'Audit log is append-only'); END;

CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY, original_name TEXT NOT NULL, stored_name TEXT NOT NULL, mime TEXT NOT NULL,
  size INTEGER NOT NULL, sha256 TEXT NOT NULL, module TEXT, uploaded_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sequences (name TEXT PRIMARY KEY, next INTEGER NOT NULL);
`;

function open(file = DB_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  return db;
}
function close() { if (db) { db.close(); db = null; } }
function get() { if (!db) open(); return db; }

const stmtCache = new Map();
function prep(sql) {
  const d = get();
  let s = stmtCache.get(sql);
  if (!s || s.__db !== d) { s = d.prepare(sql); s.__db = d; stmtCache.set(sql, s); }
  return s;
}
function all(sql, ...p) { return prep(sql).all(...p); }
function one(sql, ...p) { return prep(sql).get(...p); }
function run(sql, ...p) {
  const r = prep(sql).run(...p);
  return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
}
function insert(table, obj) {
  const keys = Object.keys(obj).filter(k => obj[k] !== undefined);
  const sql = `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
  return run(sql, ...keys.map(k => norm(obj[k]))).id;
}
function update(table, id, obj) {
  const keys = Object.keys(obj).filter(k => obj[k] !== undefined);
  if (!keys.length) return 0;
  const sql = `UPDATE ${table} SET ${keys.map(k => `${k}=?`).join(',')} WHERE id=?`;
  return run(sql, ...keys.map(k => norm(obj[k])), id).changes;
}
function norm(v) { if (typeof v === 'boolean') return v ? 1 : 0; return v === undefined ? null : v; }

// Nested-safe transaction helper using savepoints.
function tx(fn) {
  const d = get();
  const name = `sp${txDepth}`;
  d.exec(txDepth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${name}`);
  txDepth++;
  try {
    const r = fn();
    txDepth--;
    d.exec(txDepth === 0 ? 'COMMIT' : `RELEASE ${name}`);
    return r;
  } catch (e) {
    txDepth--;
    d.exec(txDepth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${name}; RELEASE ${name}`);
    throw e;
  }
}

function nextSeq(name, prefix, width = 5) {
  const row = one('SELECT next FROM sequences WHERE name=?', name);
  const n = row ? row.next : 1;
  if (row) run('UPDATE sequences SET next=? WHERE name=?', n + 1, name);
  else run('INSERT INTO sequences(name,next) VALUES (?,?)', name, n + 1);
  return `${prefix}${String(n).padStart(width, '0')}`;
}

function getSetting(key, dflt = null) {
  const r = one('SELECT value FROM settings WHERE key=?', key);
  if (!r) return dflt;
  try { return JSON.parse(r.value); } catch { return r.value; }
}
function setSetting(key, value) {
  run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value));
}

module.exports = { open, close, get, all, one, run, insert, update, tx, nextSeq, getSetting, setSetting, DATA_DIR, DB_FILE };
