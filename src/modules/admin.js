'use strict';
// Audit trail, secure document storage, backup & recovery, demo-data management.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../db');
const audit = require('../audit');
const perms = require('../permissions');
const auth = require('../auth');
const { bad, forbidden, notFound, str, today } = require('../util');

const UPLOAD_DIR = path.join(db.DATA_DIR, 'uploads');
const BACKUP_DIR = path.join(db.DATA_DIR, 'backups');
const ALLOWED = { 'application/pdf': [0x25, 0x50, 0x44, 0x46], 'image/png': [0x89, 0x50, 0x4e, 0x47], 'image/jpeg': [0xff, 0xd8, 0xff], 'image/webp': [0x52, 0x49, 0x46, 0x46] };
const MAX_UPLOAD = 5 * 1024 * 1024;

function backupNow(ctx, label = 'manual') {
  fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
  const name = `backup-${new Date().toISOString().replace(/[:.]/g, '-')}-${label}.db`;
  const file = path.join(BACKUP_DIR, name);
  db.get().exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  fs.writeFileSync(file + '.sha256', sha);
  audit.log(ctx, 'backup.create', 'backup', name, `Database backup created (${label})`);
  // Keep the 30 most recent automatic backups.
  const autos = fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('-auto.db')).sort();
  for (const f of autos.slice(0, Math.max(0, autos.length - 30))) { fs.rmSync(path.join(BACKUP_DIR, f), { force: true }); fs.rmSync(path.join(BACKUP_DIR, f + '.sha256'), { force: true }); }
  return name;
}

module.exports = (api) => {
  // ---- Audit trail ----
  api.get('/api/audit', { perm: ['audit', 'view'] }, (ctx) => {
    const q = ctx.query; const where = ['1=1'], p = [];
    if (q.user_id) { where.push('user_id=?'); p.push(q.user_id); }
    if (q.action) { where.push('action LIKE ?'); p.push(`%${q.action}%`); }
    if (q.from) { where.push('ts>=?'); p.push(q.from); }
    if (q.to) { where.push('ts<=?'); p.push(q.to + 'T23:59:59'); }
    if (q.search) { where.push('(summary LIKE ? OR entity_id LIKE ? OR username LIKE ?)'); p.push(...Array(3).fill(`%${q.search}%`)); }
    return { rows: db.all(`SELECT * FROM audit_log WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 2000`, ...p), integrity: audit.verifyChain() };
  });
  api.get('/api/login-history', { perm: ['audit', 'view'] }, () => db.all('SELECT h.*, u.full_name FROM login_history h LEFT JOIN users u ON u.id=h.user_id ORDER BY h.id DESC LIMIT 1000'));

  // ---- Attachments (receipts & supporting documents) ----
  api.post('/api/attachments', (ctx) => {
    const b = ctx.body; const module = String(b.module || '');
    if (!perms.MODULES[module] || !(perms.can(ctx, module, 'create') || perms.can(ctx, module, 'edit'))) throw forbidden('You cannot upload documents for this module');
    const mime = String(b.mime || ''); if (!ALLOWED[mime]) throw bad('Only PDF, PNG, JPEG or WEBP files are accepted');
    const buf = Buffer.from(String(b.data || ''), 'base64');
    if (!buf.length) throw bad('File is empty'); if (buf.length > MAX_UPLOAD) throw bad('File is larger than 5 MB');
    if (!ALLOWED[mime].every((byte, i) => buf[i] === byte)) throw bad('The file content does not match its type');
    fs.mkdirSync(UPLOAD_DIR, { recursive: true, mode: 0o700 });
    const stored = crypto.randomBytes(16).toString('hex');
    fs.writeFileSync(path.join(UPLOAD_DIR, stored), buf, { mode: 0o600 });
    const id = db.insert('attachments', { original_name: str(b.name, 'File name', { max: 200 }), stored_name: stored, mime, size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), module, uploaded_by: ctx.user.id });
    audit.log(ctx, 'attachment.upload', 'attachment', id, `Uploaded ${b.name} (${Math.round(buf.length / 1024)} KB) to ${module}`);
    return { id, name: b.name };
  });
  api.get('/api/attachments/:id', (ctx) => {
    const a = db.one('SELECT * FROM attachments WHERE id=?', ctx.params.id); if (!a) throw notFound('Attachment');
    if (!perms.can(ctx, a.module, 'view')) throw forbidden();
    const buf = fs.readFileSync(path.join(UPLOAD_DIR, a.stored_name));
    if (crypto.createHash('sha256').update(buf).digest('hex') !== a.sha256) throw bad('Stored document failed its integrity check');
    audit.log(ctx, 'attachment.view', 'attachment', a.id, `Viewed ${a.original_name}`);
    return { __file: { name: a.original_name, mime: a.mime, buffer: buf, inline: true } };
  });

  // ---- Backup & recovery ----
  api.get('/api/backups', { perm: ['backup', 'view'] }, () => {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    return fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('.db')).sort().reverse().map(f => ({ name: f, size: fs.statSync(path.join(BACKUP_DIR, f)).size, created: fs.statSync(path.join(BACKUP_DIR, f)).mtime }));
  });
  api.post('/api/backups', { perm: ['backup', 'create'] }, (ctx) => ({ name: backupNow(ctx, 'manual') }));
  api.get('/api/backups/:name/download', { perm: ['backup', 'export'] }, (ctx) => {
    const name = path.basename(ctx.params.name); if (!/^backup-[\w-]+\.db$/.test(name)) throw bad('Invalid backup name');
    const file = path.join(BACKUP_DIR, name); if (!fs.existsSync(file)) throw notFound('Backup');
    audit.log(ctx, 'backup.download', 'backup', name, `Downloaded backup ${name}`);
    return { __file: { name, mime: 'application/octet-stream', buffer: fs.readFileSync(file) } };
  });
  // Restore replaces the live database (a safety backup of the current state is taken first).
  api.post('/api/backups/:name/restore', { superOnly: true }, (ctx) => {
    const name = path.basename(ctx.params.name); if (!/^backup-[\w-]+\.db$/.test(name)) throw bad('Invalid backup name');
    if (!auth.verifyPassword(ctx.body.password, ctx.user.password_hash)) throw bad('Confirm with your password to restore');
    const file = path.join(BACKUP_DIR, name); if (!fs.existsSync(file)) throw notFound('Backup');
    const shaFile = file + '.sha256';
    if (fs.existsSync(shaFile) && fs.readFileSync(shaFile, 'utf8').trim() !== crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')) throw bad('Backup file failed its integrity check');
    const safety = backupNow(ctx, 'pre-restore');
    const live = db.DB_FILE;
    db.close();
    for (const ext of ['-wal', '-shm']) fs.rmSync(live + ext, { force: true });
    fs.copyFileSync(file, live);
    db.open(live);
    audit.log({ user: ctx.user, ip: ctx.ip }, 'backup.restore', 'backup', name, `Database restored from ${name} (safety copy ${safety})`);
    return { restored: name, safety_backup: safety };
  });

  // ---- Demo data ----
  api.post('/api/demo/clear', { superOnly: true }, (ctx) => {
    if (!auth.verifyPassword(ctx.body.password, ctx.user.password_hash)) throw bad('Confirm with your password');
    backupNow(ctx, 'pre-demo-clear');
    db.tx(() => {
      db.run("INSERT INTO settings(key,value) VALUES('__purge_mode','1') ON CONFLICT(key) DO UPDATE SET value='1'");
      const demoJe = 'SELECT id FROM journal_entries WHERE is_demo=1';
      db.run('UPDATE journal_lines SET cleared_recon_id=NULL WHERE entry_id IN (' + demoJe + ')');
      db.run('DELETE FROM bank_reconciliations WHERE id NOT IN (SELECT cleared_recon_id FROM journal_lines WHERE cleared_recon_id IS NOT NULL AND entry_id NOT IN (' + demoJe + '))');
      db.run('UPDATE journal_entries SET reversed_by=NULL WHERE reversed_by IN (' + demoJe + ')');
      db.run('DELETE FROM journal_lines WHERE entry_id IN (' + demoJe + ')');
      db.run('UPDATE journal_entries SET reversal_of=NULL WHERE reversal_of IN (' + demoJe + ')');
      db.run('DELETE FROM journal_entries WHERE is_demo=1');
      for (const t of ['sales_lines']) db.run(`DELETE FROM ${t} WHERE invoice_id IN (SELECT id FROM sales_invoices WHERE is_demo=1)`);
      for (const t of ['royalty_accruals', 'royalty_runs', 'royalty_payments', 'customer_receipts', 'supplier_payments', 'sales_invoices', 'expenses', 'petty_cash_txns', 'petty_cash_counts', 'bank_txns', 'print_runs', 'stock_adjustments', 'inventory_movements', 'manual_journals', 'budgets'])
        db.run(`DELETE FROM ${t} WHERE is_demo=1`);
      db.run('DELETE FROM budget_lines WHERE budget_id NOT IN (SELECT id FROM budgets)');
      // Master data: remove demo records not referenced by real transactions.
      const refd = (tbl, col) => `id NOT IN (SELECT ${col} FROM ${tbl} WHERE ${col} IS NOT NULL)`;
      db.run(`DELETE FROM royalty_agreements WHERE is_demo=1`);
      db.run(`DELETE FROM customers WHERE is_demo=1 AND ${refd('sales_invoices', 'customer_id')} AND ${refd('journal_lines', 'customer_id')}`);
      db.run(`DELETE FROM suppliers WHERE is_demo=1 AND ${refd('expenses', 'supplier_id')} AND ${refd('print_runs', 'supplier_id')} AND ${refd('journal_lines', 'supplier_id')}`);
      db.run(`UPDATE titles SET author_id=NULL WHERE author_id IN (SELECT id FROM authors WHERE is_demo=1)`);
      db.run(`DELETE FROM titles WHERE is_demo=1 AND ${refd('sales_lines', 'title_id')} AND ${refd('inventory_movements', 'title_id')} AND ${refd('journal_lines', 'title_id')} AND ${refd('budget_lines', 'title_id')}`);
      db.run(`DELETE FROM authors WHERE is_demo=1 AND ${refd('royalty_payments', 'author_id')} AND ${refd('journal_lines', 'author_id')}`);
      for (const t of ['customers', 'suppliers', 'titles', 'authors']) db.run(`UPDATE ${t} SET is_demo=0 WHERE is_demo=1`);
      // Recompute stock positions from remaining movements.
      for (const t of db.all('SELECT id FROM titles')) { const r = db.one('SELECT COALESCE(SUM(qty),0) q, COALESCE(SUM(total_cost),0) v FROM inventory_movements WHERE title_id=?', t.id); db.run('UPDATE titles SET qty_on_hand=?, stock_value=?, avg_cost=? WHERE id=?', r.q, r.v, r.q ? Math.round(r.v / r.q) : 0, t.id); }
      db.run("DELETE FROM settings WHERE key='__purge_mode'");
      db.setSetting('demo.active', false);
    });
    audit.log(ctx, 'demo.clear', 'system', null, 'All demonstration data removed; system ready for live company records');
  });
};
module.exports.backupNow = backupNow;
