'use strict';
// Authors, royalty agreements, royalty accrual runs, payments and statements.
const db = require('../db');
const audit = require('../audit');
const perms = require('../permissions');
const ledger = require('../ledger');
const workflow = require('../workflow');
const { registerGl } = require('./sales');
const { assertFunds } = require('./expenses');
const { bad, forbidden, notFound, str, int, date, toMinor, fromMinor, oneOf, today, pct } = require('../util');

workflow.register('royalty_payment', {
  table: 'royalty_payments', module: 'royalties', label: 'Royalty payment', amount: (d) => d.gross,
  describe: (d) => `${d.kind === 'advance' ? 'Advance to' : 'Royalties to'} ${(db.one('SELECT name FROM authors WHERE id=?', d.author_id) || {}).name}`,
  post: (ctx, d) => {
    assertFunds(d.pay_account_id, d.net);
    const tags = { author_id: d.author_id };
    const debitAcc = d.kind === 'advance' ? ledger.acctId('royalty_advances') : ledger.acctId('royalties_payable');
    if (d.kind === 'payment') {
      const owed = authorPayable(d.author_id);
      if (d.gross > owed) throw bad(`Payment exceeds royalties payable to this author (GHS ${fromMinor(owed).toFixed(2)})`);
    }
    const lines = [{ account_id: debitAcc, debit: d.gross, memo: d.kind === 'advance' ? 'Royalty advance' : 'Royalty payment', ...tags }, { account_id: registerGl(d.pay_account_id), credit: d.net, memo: 'Net paid', ...tags }];
    if (d.wht) lines.push({ account_id: ledger.acctId('wht_payable'), credit: d.wht, memo: 'WHT on royalties', ...tags });
    const je = ledger.post(ctx, { date: d.date, description: `Royalty ${d.kind} ${d.ref}`, source_type: 'royalty_payment', source_id: d.id, lines, is_demo: d.is_demo });
    if (d.kind === 'advance' && d.agreement_id) db.run('UPDATE royalty_agreements SET advance=advance+? WHERE id=?', d.gross, d.agreement_id);
    return je.id;
  },
  onReverse: (ctx, d) => { if (d.kind === 'advance' && d.agreement_id) db.run('UPDATE royalty_agreements SET advance=advance-? WHERE id=?', d.gross, d.agreement_id); },
});

function authorPayable(authorId, asOf = null) {
  return db.one(`SELECT COALESCE(SUM(l.credit-l.debit),0) b FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id WHERE l.account_id=? AND l.author_id=? ${asOf ? 'AND e.date<=?' : ''}`, ...[ledger.acctId('royalties_payable'), authorId, asOf].filter(x => x != null)).b;
}

// Calculate royalties for posted sales in [from,to] not yet accrued.
function calculate(from, to) {
  const out = [];
  for (const ag of db.all("SELECT g.*, t.list_price, t.title, a.name author FROM royalty_agreements g JOIN titles t ON t.id=g.title_id JOIN authors a ON a.id=g.author_id WHERE g.is_active=1 AND g.start_date<=? AND (g.end_date IS NULL OR g.end_date>=?)", to, from)) {
      const lines = db.all(`SELECT l.* FROM sales_lines l JOIN sales_invoices i ON i.id=l.invoice_id WHERE l.title_id=? AND i.status='posted' AND i.date BETWEEN ? AND ? AND i.date>=?
        AND NOT EXISTS (SELECT 1 FROM royalty_accruals ra JOIN royalty_runs rr ON rr.id=ra.run_id WHERE ra.agreement_id=? AND i.date BETWEEN rr.period_start AND rr.period_end)`, ag.title_id, from, to, ag.start_date, ag.id);
    if (!lines.length) continue;
    const units = lines.reduce((s, l) => s + l.quantity, 0);
    const net = lines.reduce((s, l) => s + l.line_total, 0);
    let base, royalty;
    if (ag.basis === 'list_price') { base = units * ag.list_price; royalty = pct(base, ag.rate); }
    else if (ag.basis === 'net_receipts') { base = net; royalty = pct(base, ag.rate); }
    else { base = units; royalty = units * ag.fixed_amount; }
    const remainingAdv = Math.max(0, ag.advance - ag.advance_recouped);
    const recouped = Math.min(royalty, remainingAdv);
    out.push({ agreement_id: ag.id, author_id: ag.author_id, author: ag.author, title_id: ag.title_id, title: ag.title, basis: ag.basis, rate: ag.rate, units, base_amount: base, royalty, advance_recouped: recouped, payable: royalty - recouped, line_ids: lines.map(l => l.id) });
  }
  return out;
}

module.exports = (api) => {
  const canTerms = (ctx) => perms.hasScope(ctx, 'royalty_agreements');

  api.get('/api/authors', { perm: ['royalties', 'view'] }, (ctx) => db.all('SELECT * FROM authors ORDER BY name').map(a => ({
    ...a, bank_details: canTerms(ctx) ? a.bank_details : undefined, tin: canTerms(ctx) ? a.tin : undefined,
    titles: db.all('SELECT id, title FROM titles WHERE author_id=?', a.id),
    payable: canTerms(ctx) ? fromMinor(authorPayable(a.id)) : null,
  })));
  api.post('/api/authors', { perm: ['royalties', 'create'] }, (ctx) => saveAuthor(ctx, null));
  api.put('/api/authors/:id', { perm: ['royalties', 'edit'] }, (ctx) => saveAuthor(ctx, +ctx.params.id));
  function saveAuthor(ctx, id) {
    const b = ctx.body;
    const rec = { name: str(b.name, 'Author name', { max: 150 }), phone: str(b.phone, 'Phone', { required: false }), email: str(b.email, 'Email', { required: false }), address: str(b.address, 'Address', { required: false }), tin: str(b.tin, 'TIN', { required: false }), bank_details: str(b.bank_details, 'Bank details', { required: false }), is_active: b.is_active === false ? 0 : 1 };
    const before = id ? db.one('SELECT * FROM authors WHERE id=?', id) : null;
    if (id) db.update('authors', id, rec); else id = db.insert('authors', rec);
    audit.log(ctx, 'author.save', 'author', id, `${before ? 'Updated' : 'Registered'} author ${rec.name}`, before, rec);
    return { id };
  }

  api.get('/api/royalty-agreements', { perm: ['royalties', 'view'], scope: 'royalty_agreements' }, () => db.all('SELECT g.*, a.name author, t.title FROM royalty_agreements g JOIN authors a ON a.id=g.author_id JOIN titles t ON t.id=g.title_id ORDER BY a.name')
    .map(g => ({ ...g, fixed_amount: fromMinor(g.fixed_amount), advance: fromMinor(g.advance), advance_recouped: fromMinor(g.advance_recouped), advance_remaining: fromMinor(g.advance - g.advance_recouped) })));
  api.post('/api/royalty-agreements', { perm: ['royalties', 'create'], scope: 'royalty_agreements' }, (ctx) => {
    const b = ctx.body;
    const rec = { author_id: int(b.author_id, 'Author'), title_id: int(b.title_id, 'Title'), basis: oneOf(b.basis, 'Royalty basis', ['list_price', 'net_receipts', 'fixed_per_unit']), rate: Number(b.rate || 0), fixed_amount: toMinor(b.fixed_amount, 'Fixed amount per copy'), start_date: date(b.start_date, 'Start date'), end_date: date(b.end_date, 'End date', { required: false }), terms: str(b.terms, 'Terms', { required: false, max: 2000 }), is_active: b.is_active === false ? 0 : 1 };
    if (rec.basis !== 'fixed_per_unit' && !(rec.rate > 0 && rec.rate <= 100)) throw bad('Royalty rate must be between 0 and 100%');
    if (rec.basis === 'fixed_per_unit' && rec.fixed_amount <= 0) throw bad('Enter the fixed royalty per copy');
    let id = b.id ? +b.id : null; const before = id ? db.one('SELECT * FROM royalty_agreements WHERE id=?', id) : null;
    if (before) db.update('royalty_agreements', id, rec); else id = db.insert('royalty_agreements', rec);
    if (!db.one('SELECT author_id FROM titles WHERE id=?', rec.title_id).author_id) db.run('UPDATE titles SET author_id=? WHERE id=?', rec.author_id, rec.title_id);
    audit.log(ctx, 'royalty_agreement.save', 'royalty_agreement', id, `${before ? 'Updated' : 'Created'} royalty agreement (${rec.basis} ${rec.rate}%)`, before, rec);
    return { id };
  });

  api.get('/api/royalties/preview', { perm: ['royalties', 'view'], scope: 'royalty_agreements' }, (ctx) => {
    const from = date(ctx.query.from, 'From'), to = date(ctx.query.to, 'To');
    return calculate(from, to).map(r => ({ ...r, base_amount: r.basis === 'fixed_per_unit' ? r.base_amount : fromMinor(r.base_amount), royalty: fromMinor(r.royalty), advance_recouped: fromMinor(r.advance_recouped), payable: fromMinor(r.payable) }));
  });
  // Accrue royalties: Dr Author Royalties (expense) / Cr Royalty Advances (recoupment) / Cr Royalties Payable.
  api.post('/api/royalties/accrue', { perm: ['royalties', 'approve'], scope: 'royalty_agreements' }, (ctx) => {
    const from = date(ctx.body.from, 'From'), to = date(ctx.body.to, 'To');
    if (from > to) throw bad('Period start must be before period end');
    const postDate = date(ctx.body.date || to, 'Posting date'); ledger.assertOpenPeriod(postDate);
    return db.tx(() => {
      const rows = calculate(from, to).filter(r => r.royalty > 0);
      if (!rows.length) throw bad('No unaccrued royalties for this period');
      const total = rows.reduce((s, r) => s + r.royalty, 0);
      const runId = db.insert('royalty_runs', { ref: db.nextSeq('roy', 'ROY-', 5), period_start: from, period_end: to, date: postDate, total, created_by: ctx.user.id });
      const lines = [];
      for (const r of rows) {
        db.insert('royalty_accruals', { run_id: runId, agreement_id: r.agreement_id, author_id: r.author_id, title_id: r.title_id, units: r.units, base_amount: r.base_amount, royalty: r.royalty, advance_recouped: r.advance_recouped, payable: r.payable });
        db.run('UPDATE royalty_agreements SET advance_recouped=advance_recouped+? WHERE id=?', r.advance_recouped, r.agreement_id);
        for (const id of r.line_ids) db.run('UPDATE sales_lines SET royalty_accrued=1 WHERE id=?', id);
        const tags = { author_id: r.author_id, title_id: r.title_id };
        lines.push({ account_id: ledger.acctId('royalty_expense'), debit: r.royalty, memo: `${r.title}: ${r.units} units`, ...tags });
        if (r.advance_recouped) lines.push({ account_id: ledger.acctId('royalty_advances'), credit: r.advance_recouped, memo: 'Advance recouped', ...tags });
        if (r.payable) lines.push({ account_id: ledger.acctId('royalties_payable'), credit: r.payable, memo: `Royalty due to ${r.author}`, ...tags });
      }
      const je = ledger.post(ctx, { date: postDate, description: `Royalty accrual ${from} to ${to}`, source_type: 'royalty_run', source_id: runId, lines });
      db.run('UPDATE royalty_runs SET journal_entry_id=? WHERE id=?', je.id, runId);
      audit.log(ctx, 'royalty.accrue', 'royalty_run', runId, `Accrued royalties ${from}–${to}: GHS ${fromMinor(total).toFixed(2)} for ${rows.length} agreement(s)`);
      return { id: runId, total: fromMinor(total), journal: je.ref };
    });
  });
  api.get('/api/royalty-runs', { perm: ['royalties', 'view'], scope: 'royalty_agreements' }, () => db.all('SELECT r.*, u.full_name created_by_name FROM royalty_runs r LEFT JOIN users u ON u.id=r.created_by ORDER BY r.id DESC').map(r => ({ ...r, total: fromMinor(r.total),
    accruals: db.all('SELECT ra.*, a.name author, t.title FROM royalty_accruals ra JOIN authors a ON a.id=ra.author_id JOIN titles t ON t.id=ra.title_id WHERE run_id=?', r.id).map(x => ({ ...x, royalty: fromMinor(x.royalty), payable: fromMinor(x.payable), advance_recouped: fromMinor(x.advance_recouped) })) })));

  api.get('/api/royalty-payments', { perm: ['royalties', 'view'], scope: 'royalty_agreements' }, () => db.all('SELECT p.*, a.name author FROM royalty_payments p JOIN authors a ON a.id=p.author_id ORDER BY p.date DESC, p.id DESC').map(p => ({ ...p, gross: fromMinor(p.gross), wht: fromMinor(p.wht), net: fromMinor(p.net) })));
  api.post('/api/royalty-payments', { perm: ['royalties', 'create'], scope: 'royalty_agreements' }, (ctx) => {
    const b = ctx.body; const d = date(b.date); ledger.assertOpenPeriod(d);
    const author = db.one('SELECT * FROM authors WHERE id=?', int(b.author_id, 'Author')); if (!author) throw bad('Author not found');
    const kind = oneOf(b.kind || 'payment', 'Kind', ['payment', 'advance']);
    const gross = toMinor(b.gross, 'Gross amount', { allowZero: false });
    let wht = 0; if (b.wht_code) { const t = db.one("SELECT * FROM tax_rates WHERE code=? AND kind='withholding'", b.wht_code); if (!t) throw bad('WHT code not valid'); wht = pct(gross, t.rate); }
    if (kind === 'payment' && gross > authorPayable(author.id)) throw bad(`Royalties payable to ${author.name} are GHS ${fromMinor(authorPayable(author.id)).toFixed(2)}`);
    if (kind === 'advance' && !b.agreement_id) throw bad('Select the agreement this advance relates to');
    const id = db.insert('royalty_payments', { ref: db.nextSeq('rpy', 'RPY-', 5), date: d, author_id: author.id, kind, agreement_id: b.agreement_id || null, gross, wht, net: gross - wht, pay_account_id: int(b.pay_account_id, 'Paid from'), notes: str(b.notes, 'Notes', { required: false }), created_by: ctx.user.id, client_key: b.client_key || null });
    audit.log(ctx, 'royalty_payment.create', 'royalty_payment', id, `Royalty ${kind} to ${author.name}: GHS ${fromMinor(gross).toFixed(2)}`);
    return workflow.submit(ctx, 'royalty_payment', id);
  });

  // Author royalty statement
  api.get('/api/authors/:id/statement', { perm: ['royalties', 'view'], scope: 'royalty_agreements' }, (ctx) => {
    const a = db.one('SELECT * FROM authors WHERE id=?', ctx.params.id); if (!a) throw notFound('Author');
    const from = ctx.query.from || '2000-01-01', to = ctx.query.to || today();
    const accruals = db.all('SELECT ra.*, r.ref, r.period_start, r.period_end, r.date, t.title FROM royalty_accruals ra JOIN royalty_runs r ON r.id=ra.run_id JOIN titles t ON t.id=ra.title_id WHERE ra.author_id=? AND r.date BETWEEN ? AND ? ORDER BY r.date', a.id, from, to)
      .map(x => ({ ...x, royalty: fromMinor(x.royalty), payable: fromMinor(x.payable), advance_recouped: fromMinor(x.advance_recouped), base_amount: fromMinor(x.base_amount) }));
    const payments = db.all("SELECT * FROM royalty_payments WHERE author_id=? AND status='posted' AND date BETWEEN ? AND ? ORDER BY date", a.id, from, to).map(p => ({ ...p, gross: fromMinor(p.gross), wht: fromMinor(p.wht), net: fromMinor(p.net) }));
    const agreements = db.all('SELECT g.*, t.title FROM royalty_agreements g JOIN titles t ON t.id=g.title_id WHERE author_id=?', a.id).map(g => ({ ...g, advance: fromMinor(g.advance), advance_recouped: fromMinor(g.advance_recouped), fixed_amount: fromMinor(g.fixed_amount) }));
    return { author: a, from, to, agreements, accruals, payments, opening_payable: fromMinor(authorPayable(a.id, require('../util').addDays(from, -1))), closing_payable: fromMinor(authorPayable(a.id, to)), company: db.getSetting('company.name') };
  });
};
module.exports.authorPayable = authorPayable;
module.exports.calculate = calculate;
