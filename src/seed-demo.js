'use strict';
// Generates realistic DEMONSTRATION data by running every transaction through the
// real application logic (so the ledger, stock and sub-ledgers are consistent).
// All records created here are flagged is_demo=1 and can be removed in one step
// from Settings → Demo data.
const db = require('./db');
const auth = require('./auth');
const ledger = require('./ledger');
const app = require('./app');
const { call } = require('./server');
const { addDays, endOfMonth, monthsBetween, today } = require('./util');

const DEMO_PASSWORD = 'Demo@2026pass';
const ADMIN_DEMO_PASSWORD = 'Admin@2026demo';

let seed = 20260101;
const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const ri = (a, b) => Math.floor(a + rnd() * (b - a + 1));
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const round2 = (x) => Math.round(x * 100) / 100;

async function run() {
  app.init({ quiet: true });
  if (db.one('SELECT COUNT(*) c FROM journal_entries').c > 0) { console.log('The database already contains transactions; demo data was not added.'); return; }
  const END = today();
  const START = `${Number(END.slice(0, 4)) - 1}-01-01`;
  const sys = { username: 'demo-seed' };
  ledger.ensureFiscalYearFor(sys, START);
  ledger.ensureFiscalYearFor(sys, END);

  // ---- Users ----
  const admin = db.one("SELECT * FROM users WHERE username='admin'");
  db.run('UPDATE users SET password_hash=?, must_change_password=0, full_name=?, email=? WHERE id=?', auth.hashPassword(ADMIN_DEMO_PASSWORD), 'Ama Owusu (Head Administrator)', 'admin@example.com', admin.id);
  const roleId = (n) => db.one('SELECT id FROM roles WHERE name=?', n).id;
  const mkUser = (username, full_name, role, job) => {
    const id = db.insert('users', { username, full_name, email: `${username}@example.com`, job_title: job, role_id: roleId(role), password_hash: auth.hashPassword(DEMO_PASSWORD), must_change_password: 0, created_by: admin.id });
    return db.one('SELECT * FROM users WHERE id=?', id);
  };
  const U = {
    admin: db.one('SELECT * FROM users WHERE id=?', admin.id),
    fm: mkUser('fmanager', 'Kwame Mensah', 'Finance Manager', 'Finance Manager'),
    acct: mkUser('accountant', 'Efua Asante', 'Accountant', 'Accountant'),
    cash: mkUser('cashier', 'Yaw Boateng', 'Cashier', 'Cashier'),
    sales: mkUser('sales', 'Abena Ofori', 'Sales Officer', 'Sales Officer'),
    view: mkUser('viewer', 'Kofi Agyeman', 'Management Viewer', 'Managing Director'),
  };
  const A = U.admin;
  const post = (path, body, user = A) => call('POST', path, { user, body });
  const reg = (kind, name) => db.one(`SELECT id FROM bank_accounts WHERE kind=? ${name ? 'AND name LIKE ?' : ''} ORDER BY id`, ...[kind, name && `%${name}%`].filter(Boolean)).id;
  const acc = (code) => db.one('SELECT id FROM accounts WHERE code=?', code).id;
  const BANK = reg('bank', 'Main'), SAVINGS = reg('bank', 'Savings'), CASH = reg('cash'), PETTY = reg('petty_cash'), MOMO = reg('mobile_money');
  const dept = (n) => db.one('SELECT id FROM departments WHERE name=?', n).id;

  // ---- Master data (fictional) ----
  const sup = {};
  for (const [k, name, kind, terms] of [
    ['printer1', 'Kente Press Printing Ltd', 'Printer', 45], ['printer2', 'Volta Offset Printers', 'Printer', 30], ['paper', 'Adinkra Paper Supplies', 'Materials', 30],
    ['ads', 'Gold Coast Media & Advertising', 'Marketing', 30], ['landlord', 'Osu Properties Ltd', 'Landlord', 0], ['ecg', 'Power Distribution Services', 'Utility', 14],
    ['isp', 'Coastal Broadband', 'Internet', 14], ['freelance', 'Editorial Freelancers Collective', 'Editorial', 14], ['courier', 'SwiftMove Couriers', 'Transport', 14], ['insure', 'KINGDAWEN Insurance Co.', 'Insurance', 30],
  ]) sup[k] = (await post('/api/suppliers', { name, kind, payment_terms_days: terms, phone: '+233 30 000 0000', email: `${k}@example.com` })).id;

  const custSpec = [
    ['Accra Central Bookshop', 'Bookshops and bookstores', 60000, 45], ['Kumasi Readers Hub', 'Bookshops and bookstores', 50000, 45], ['Cape Coast University Bookshop', 'Bookshops and bookstores', 40000, 30],
    ['Achimota Senior High School', 'Schools and educational institutions', 80000, 60], ['Tamale Girls’ School', 'Schools and educational institutions', 40000, 60], ['Ridge International School', 'Schools and educational institutions', 60000, 60],
    ['West African Book Distributors', 'Wholesale distributors', 150000, 60], ['Northern Books Wholesale', 'Wholesale distributors', 90000, 45],
    ['Ministry Training Institute', 'Corporate and institutional orders', 50000, 30], ['Harbour Bank Staff Library', 'Corporate and institutional orders', 30000, 30],
    ['Walk-in Customers', 'Direct book sales', 0, 0], ['Online Store Customers', 'Online sales', 0, 0],
  ];
  const customers = [];
  for (const [name, channel, limit, terms] of custSpec) customers.push({ id: (await post('/api/customers', { name, kind: channel, credit_limit: limit, payment_terms_days: terms, phone: '+233 24 000 0000' })).id, name, channel });
  db.run("UPDATE customers SET assigned_user_id=? WHERE name LIKE '%Bookshop%' OR name LIKE '%Readers%'", U.sales.id);

  const authors = [];
  for (const n of ['Akosua Darko', 'Nana Kweku Appiah', 'Esi Badu', 'Kojo Antwi-Ansah', 'Adwoa Sarpong', 'Dr. Yaw Amoako']) authors.push((await post('/api/authors', { name: n, phone: '+233 20 000 0000', email: n.toLowerCase().replace(/[^a-z]/g, '') + '@example.com', tin: 'P00' + ri(1000000, 9999999), bank_details: 'Bank transfer – details on file' })).id);
  const titleSpec = [
    ['978-9988-0-1001-1', 'The Harmattan Letters', '1st', 0, 95, 'Fiction', 'list_price', 10], ['978-9988-0-1002-8', 'Mathematics for JHS Book 1', '3rd', 5, 65, 'Education', 'net_receipts', 8],
    ['978-9988-0-1003-5', 'Mathematics for JHS Book 2', '3rd', 5, 65, 'Education', 'net_receipts', 8], ['978-9988-0-1004-2', 'Ananse Tales for Children', '2nd', 2, 45, 'Children', 'list_price', 7.5],
    ['978-9988-0-1005-9', 'Integrated Science for SHS', '2nd', 5, 120, 'Education', 'net_receipts', 10], ['978-9988-0-1006-6', 'Rivers of Gold: A History', '1st', 3, 180, 'Non-fiction', 'list_price', 12],
    ['978-9988-0-1007-3', 'Twi Made Simple', '4th', 4, 55, 'Language', 'fixed_per_unit', 5], ['978-9988-0-1008-0', 'Midnight at Makola', '1st', 1, 85, 'Fiction', 'list_price', 10],
    ['978-9988-0-1009-7', 'Business Studies Essentials', '1st', 5, 110, 'Education', 'net_receipts', 10], ['978-9988-0-1010-3', 'Colours of Kente (Picture Book)', '1st', 2, 70, 'Children', 'list_price', 8],
  ];
  const titles = [];
  for (const [isbn, title, edition, ai, price, cat, basis, rate] of titleSpec) {
    const id = (await post('/api/titles', { isbn, title, edition, author_id: authors[ai], list_price: price, category: cat, reorder_level: 300, department_id: dept('Editorial') })).id;
    titles.push({ id, title, price, cat, unitCost: round2(price * (0.22 + rnd() * 0.1)) });
    await post('/api/royalty-agreements', { author_id: authors[ai], title_id: id, basis, rate: basis === 'fixed_per_unit' ? 0 : rate, fixed_amount: basis === 'fixed_per_unit' ? rate : 0, start_date: START, terms: `${basis.replace(/_/g, ' ')} royalty, paid quarterly` });
  }

  // ---- Opening balances ----
  await post('/api/journals', { date: START, description: 'Opening balances brought forward', entry_type: 'opening', auto_balance: true, lines: [
    { account_id: acc('1130'), debit: 95000 }, { account_id: acc('1140'), debit: 60000 }, { account_id: acc('1110'), debit: 8000 }, { account_id: acc('1150'), debit: 4000 },
    { account_id: acc('1510'), debit: 120000 }, { account_id: acc('1520'), debit: 35000 }, { account_id: acc('1530'), debit: 90000 }, { account_id: acc('1540'), debit: 25000 },
    { account_id: acc('1590'), credit: 60000 }, { account_id: acc('2210'), credit: 80000 }, { account_id: acc('3100'), credit: 300000 },
  ] });
  await post('/api/pettycash', { date: START, type: 'replenishment', amount: 3000, description: 'Opening petty cash float', source_account_id: BANK });
  db.setSetting('pettycash.float', 300000);
  for (const t of titles) await post('/api/stock-adjustments', { date: START, title_id: t.id, type: 'opening', qty: ri(600, 1800), unit_cost: t.unitCost, reason: 'Opening stock count' });

  // ---- Monthly activity ----
  const channelDiscount = { 'Direct book sales': [0, 5], 'Bookshops and bookstores': [25, 35], 'Schools and educational institutions': [10, 20], 'Online sales': [0, 10], 'Wholesale distributors': [35, 45], 'Corporate and institutional orders': [10, 15] };
  const channelQty = { 'Direct book sales': [1, 4], 'Bookshops and bookstores': [10, 45], 'Schools and educational institutions': [25, 110], 'Online sales': [1, 3], 'Wholesale distributors': [60, 160], 'Corporate and institutional orders': [15, 60] };
  const season = [1.35, 1.0, 0.85, 0.8, 1.15, 0.9, 0.75, 0.85, 1.45, 1.1, 0.95, 1.2];
  const months = monthsBetween(START, END);
  let growth = 1.0;
  for (const m of months) {
    const mi = Number(m.slice(5)) - 1; const last = m === END.slice(0, 7) ? END : endOfMonth(m);
    const dayIn = (a = 1, b = 28) => { const d = `${m}-${String(ri(a, b)).padStart(2, '0')}`; return d > last ? last : d; };
    growth *= 1.008;
    // Print runs for low stock titles
    for (const t of titles) {
      const tt = db.one('SELECT qty_on_hand FROM titles WHERE id=?', t.id);
      if (tt.qty_on_hand < 600) {
        const qty = ri(12, 25) * 100; const cost = round2(qty * t.unitCost * (0.95 + rnd() * 0.12));
        await post('/api/print-runs', { date: dayIn(1, 5), title_id: t.id, supplier_id: pick([sup.printer1, sup.printer2]), quantity: qty, printing_cost: round2(cost * 0.85), other_cost: round2(cost * 0.15), payment_method: 'credit', notes: 'Reprint' });
      }
    }
    // Sales invoices
    const n = Math.round(ri(18, 26) * season[mi]);
    for (let i = 0; i < n; i++) {
      const c = pick(customers); const ch = c.channel;
      const nLines = ch.includes('Direct') || ch.includes('Online') ? ri(1, 2) : ri(1, 3);
      const used = new Set(); const lines = [];
      for (let k = 0; k < nLines; k++) {
        let t = pick(ch.includes('Schools') ? titles.filter(x => x.cat === 'Education' || x.cat === 'Language' || rnd() < 0.2) : titles);
        if (used.has(t.id)) continue; used.add(t.id);
        const stock = db.one('SELECT qty_on_hand FROM titles WHERE id=?', t.id).qty_on_hand;
        const qty = Math.min(stock - 5, Math.round(ri(...channelQty[ch]) * growth));
        if (qty < 1) continue;
        lines.push({ line_type: 'title', title_id: t.id, quantity: qty, unit_price: t.price, discount_pct: ri(...channelDiscount[ch]) });
      }
      if (ch.includes('Corporate') && rnd() < 0.3) lines.push({ line_type: 'service', revenue_account_id: acc('4200'), description: 'Printing of annual report / training manuals', quantity: 1, unit_price: ri(8, 25) * 1000 });
      if (!lines.length) continue;
      const cashy = ch.includes('Direct') || ch.includes('Online');
      const method = cashy ? pick(['cash', 'mobile_money', 'card']) : (rnd() < 0.15 ? 'bank_transfer' : 'credit');
      await post('/api/sales', { date: dayIn(), customer_id: c.id, channel: ch, payment_method: method, deposit_account_id: method === 'cash' ? CASH : method === 'mobile_money' ? MOMO : BANK, lines, override_credit_limit: true, salesperson: pick([U.sales.full_name, U.cash.full_name, 'Kwesi Addo']), department_id: dept('Sales & Distribution') }, A);
    }
    if (rnd() < 0.35) await post('/api/sales', { date: dayIn(), customer_id: customers[8].id, channel: 'Corporate and institutional orders', payment_method: 'bank_transfer', deposit_account_id: BANK, lines: [{ line_type: 'service', revenue_account_id: acc('4300'), description: 'Publishing services contract – manuscript to print', quantity: 1, unit_price: ri(15, 40) * 1000 }] });
    if (rnd() < 0.4) await post('/api/sales', { date: dayIn(), customer_id: customers[6].id, channel: 'Wholesale distributors', payment_method: 'credit', override_credit_limit: true, lines: [{ line_type: 'service', revenue_account_id: acc('4400'), description: 'Distribution fees – third-party titles', quantity: 1, unit_price: ri(4, 12) * 1000 }] });
    // Cash takings banked
    const cashBal = ledger.accountBalance(acc('1110'), last);
    if (cashBal > 600000) await post('/api/bank-txns', { date: last, type: 'transfer', bank_account_id: CASH, to_bank_account_id: BANK, amount: round2(cashBal / 100 - 3000), description: 'Cash takings banked' });
    const momoBal = ledger.accountBalance(acc('1150'), last);
    if (momoBal > 500000) await post('/api/bank-txns', { date: last, type: 'transfer', bank_account_id: MOMO, to_bank_account_id: BANK, amount: round2(momoBal / 100 - 1000), description: 'MoMo sweep to bank' });
    // Customer receipts for older credit invoices
    for (const inv of db.all("SELECT * FROM sales_invoices WHERE status='posted' AND total>amount_paid AND date<=?", addDays(last, -ri(25, 40)))) {
      if (rnd() < 0.82) { const amt = rnd() < 0.85 ? (inv.total - inv.amount_paid) / 100 : round2((inv.total - inv.amount_paid) / 200); await post('/api/receipts', { date: dayIn(10, 28) < inv.date ? last : dayIn(10, 28), customer_id: inv.customer_id, invoice_id: inv.id, amount: amt, method: 'bank_transfer', deposit_account_id: BANK }); }
    }
    // Operating expenses
    const ex = (day, account, description, amount, method = 'bank_transfer', supplier, extra = {}) => post('/api/expenses', { date: `${m}-${String(day).padStart(2, '0')}` > last ? last : `${m}-${String(day).padStart(2, '0')}`, account_id: acc(account), description, amount: round2(amount), payment_method: method, pay_account_id: method === 'cash' ? CASH : BANK, supplier_id: supplier, beneficiary: supplier ? undefined : description, department_id: extra.dept || dept('Administration'), ...extra, confirm_duplicate: true });
    await ex(1, '6400', `Office rent – ${m}`, 12000, 'bank_transfer', sup.landlord);
    await ex(ri(8, 14), '6500', `Electricity & water – ${m}`, 2200 + rnd() * 900 * (1 + mi / 24), 'credit', sup.ecg);
    await ex(ri(5, 10), '6550', `Internet & telephone – ${m}`, 950, 'credit', sup.isp);
    await ex(Math.min(28, 27), '6300', `Staff salaries – ${m}`, 34000 * (m >= `${END.slice(0, 4)}-01` ? 1.08 : 1), 'bank_transfer', null, { dept: dept('Administration') });
    await ex(Math.min(28, 27), '6310', `Employer SSNIT 13% – ${m}`, 4420 * (m >= `${END.slice(0, 4)}-01` ? 1.08 : 1), 'bank_transfer', null);
    await ex(ri(3, 20), '6200', `Advertising campaign – ${m}`, 2500 + rnd() * 6000 * season[mi], 'credit', sup.ads, { dept: dept('Marketing') });
    await ex(ri(3, 25), '6600', `Book deliveries – ${m}`, 1200 + rnd() * 2200 * season[mi], 'credit', sup.courier, { dept: dept('Sales & Distribution') });
    await ex(ri(3, 25), '6100', `Copy-editing & proofreading – ${m}`, 1500 + rnd() * 4500, 'credit', sup.freelance, { dept: dept('Editorial'), wht_code: 'WHT-SERV' });
    await ex(ri(3, 25), '6700', `Office supplies – ${m}`, 600 + rnd() * 900, 'bank_transfer', null);
    if (mi % 3 === 0) await ex(5, '6850', `Insurance premium – Q${mi / 3 + 1}`, 4800, 'credit', sup.insure);
    if (rnd() < 0.3) await ex(ri(3, 25), '6750', 'Repairs – printing equipment servicing', 800 + rnd() * 2500, 'bank_transfer', null, { dept: dept('Production & Printing') });
    await post('/api/bank-txns', { date: last, type: 'charge', bank_account_id: BANK, amount: round2(85 + rnd() * 60), description: `Bank charges – ${m}` });
    if (mi % 3 === 2) await post('/api/bank-txns', { date: last, type: 'interest', bank_account_id: SAVINGS, amount: round2(900 + rnd() * 300), description: `Savings interest – ${m}` });
    await post('/api/journals', { date: last, description: `Monthly depreciation – ${m}`, entry_type: 'adjustment', lines: [{ account_id: acc('6900'), debit: 3250, department_id: dept('Administration') }, { account_id: acc('1590'), credit: 3250 }] });
    if (mi % 3 === 2) await post('/api/bank-txns', { date: last, type: 'payment', bank_account_id: BANK, counter_account_id: acc('2210'), amount: 5000, description: 'Loan principal repayment – quarter' });
    if (mi % 3 === 2) await post('/api/bank-txns', { date: last, type: 'payment', bank_account_id: BANK, counter_account_id: acc('8100'), amount: round2(80000 * 0.24 / 4), description: 'Loan interest – quarter' });
    // Petty cash
    for (let k = 0; k < ri(5, 9); k++) {
      const bal = ledger.accountBalance(acc('1120'));
      const [code, desc] = pick([['6600', 'Taxi fare – deliveries to bookshop'], ['6700', 'Printer toner & paper'], ['6320', 'Staff refreshments'], ['6600', 'Fuel for delivery van'], ['6700', 'Courier envelopes'], ['6750', 'Minor office repairs']]);
      const amt = round2(40 + rnd() * 320);
      if (amt * 100 > bal) break;
      await post('/api/pettycash', { date: dayIn(), type: 'disbursement', amount: amt, description: desc, account_id: acc(code), recipient: pick(['Kwesi (Driver)', 'Afua (Admin)', 'Selorm (Stores)', 'Ato (Messenger)']), authorized_by: U.fm.full_name });
    }
    const pcBal = ledger.accountBalance(acc('1120'));
    if (pcBal < 150000) await post('/api/pettycash', { date: last, type: 'replenishment', amount: round2(3000 - pcBal / 100), description: `Petty cash top-up – ${m}`, source_account_id: BANK });
    // Complimentary / damaged copies
    if (rnd() < 0.6) await post('/api/stock-adjustments', { date: dayIn(), title_id: pick(titles.filter(t => db.one('SELECT qty_on_hand q FROM titles WHERE id=?', t.id).q > 100)).id, type: 'complimentary', qty: ri(5, 25), reason: pick(['Review copies to media', 'Copies to schools for evaluation', 'Author complimentary copies']) });
    if (rnd() < 0.25) await post('/api/stock-adjustments', { date: dayIn(), title_id: pick(titles.filter(t => db.one('SELECT qty_on_hand q FROM titles WHERE id=?', t.id).q > 100)).id, type: 'damaged', qty: ri(3, 20), reason: 'Water-damaged copies in warehouse' });
    // Supplier payments for older bills
    const { openBills } = require('./modules/expenses');
    for (const s of Object.values(sup)) {
      const owed = openBills(s).filter(b => b.date <= addDays(last, -25)).reduce((a, b) => a + b.outstanding, 0);
      if (owed > 0 && rnd() < 0.85) await post('/api/supplier-payments', { date: last, supplier_id: s, amount: owed / 100, method: 'bank_transfer', pay_account_id: BANK });
    }
    // Keep the main account funded from savings where necessary.
    const mainBal = ledger.accountBalance(acc('1130'), last);
    if (mainBal < 2000000 && ledger.accountBalance(acc('1140'), last) > 3000000) await post('/api/bank-txns', { date: last, type: 'transfer', bank_account_id: SAVINGS, to_bank_account_id: BANK, amount: 25000, description: 'Transfer from savings' });
    if (mainBal > 25000000) await post('/api/bank-txns', { date: last, type: 'transfer', bank_account_id: BANK, to_bank_account_id: SAVINGS, amount: 80000, description: 'Transfer surplus to savings' });
    // Quarterly royalties: accrue at quarter end, pay the following month.
    if (mi % 3 === 2 && last === endOfMonth(m)) {
      const qs = `${m.slice(0, 4)}-${String(mi - 1).padStart(2, '0')}-01`;
      try { await post('/api/royalties/accrue', { from: qs, to: last, date: last }); } catch (e) { if (!/No unaccrued/.test(e.message)) throw e; }
    }
    if (mi % 3 === 0 && m !== months[0]) {
      for (const a of authors) {
        const owed = require('./modules/royalties').authorPayable(a);
        if (owed > 0) await post('/api/royalty-payments', { date: dayIn(10, 20), author_id: a, kind: 'payment', gross: owed / 100, wht_code: 'WHT-ROY', pay_account_id: BANK });
      }
    }
    // Year-end close of the previous year once January activity begins.
    if (m.endsWith('-12') && m !== END.slice(0, 7)) {
      await post('/api/bank-txns', { date: last, type: 'payment', bank_account_id: BANK, counter_account_id: acc('8300'), amount: 18000, description: 'Corporate income tax – final instalment' });
    }
  }
  // Close the prior financial year.
  const fyPrev = db.one('SELECT * FROM fiscal_years WHERE start_date=?', START);
  await post(`/api/fiscal-years/${fyPrev.id}/close`, {});

  // ---- Budgets & forecasts for the current year ----
  const fyCur = db.one('SELECT * FROM fiscal_years WHERE ? BETWEEN start_date AND end_date', END);
  const b = await post('/api/budgets', { name: `Operating Budget ${fyCur.name}`, fiscal_year_id: fyCur.id, kind: 'budget', scenario: 'realistic', seed: 'actuals', revenue_growth: 12, cost_growth: 6, notes: 'Prior-year actuals +12% revenue, +6% costs' });
  await post(`/api/budgets/${b.id}/status`, { status: 'approved' });
  for (const [sc, rg, cg] of [['optimistic', 20, 5], ['realistic', 10, 6], ['conservative', -5, 8]])
    await post('/api/budgets', { name: `${sc[0].toUpperCase() + sc.slice(1)} forecast ${fyCur.name}`, fiscal_year_id: fyCur.id, kind: 'forecast', scenario: sc, seed: 'actuals', revenue_growth: rg, cost_growth: cg });

  // ---- Bank reconciliation of main account to end of previous month ----
  const recTo = addDays(END.slice(0, 7) + '-01', -1);
  const lines = db.all('SELECT l.id, l.debit, l.credit FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id WHERE l.account_id=? AND e.date<=?', acc('1130'), recTo);
  const stmt = lines.reduce((s, l) => s + l.debit - l.credit, 0) / 100;
  await post(`/api/bank-accounts/${BANK}/reconcile`, { statement_date: recTo, statement_balance: stmt, cleared_line_ids: lines.map(l => l.id), notes: 'Agreed to bank statement' });
  // A petty cash count
  await post('/api/pettycash/count', { date: END, counted: ledger.accountBalance(acc('1120')) / 100, notes: 'Month-end count – agreed' });

  // ---- Items awaiting approval ----
  await post('/api/expenses', { date: END, account_id: acc('6200'), description: 'Book launch event – venue & refreshments', amount: 8500, payment_method: 'bank_transfer', pay_account_id: BANK, beneficiary: 'Alliance Events Centre', department_id: dept('Marketing') }, U.acct);
  await post('/api/pettycash', { date: END, type: 'disbursement', amount: 180, description: 'Printer cartridges', account_id: acc('6700'), recipient: 'Afua (Admin)', authorized_by: U.fm.full_name }, U.cash);
  await post('/api/journals', { date: END, description: 'Accrue December audit fee', entry_type: 'adjustment', lines: [{ account_id: acc('6800'), debit: 15000 }, { account_id: acc('2130'), credit: 15000 }] }, U.acct);
  await post('/api/bank-txns', { date: END, type: 'payment', bank_account_id: BANK, counter_account_id: acc('1540'), amount: 32000, description: 'New laptops for editorial team', payee: 'TechHub Ghana' }, U.acct);

  // Flag everything as demonstration data.
  for (const t of ['journal_entries', 'sales_invoices', 'customer_receipts', 'expenses', 'supplier_payments', 'petty_cash_txns', 'petty_cash_counts', 'bank_txns', 'print_runs', 'stock_adjustments', 'inventory_movements', 'royalty_runs', 'royalty_accruals', 'royalty_payments', 'manual_journals', 'budgets', 'customers', 'suppliers', 'authors', 'titles', 'royalty_agreements'])
    db.run(`UPDATE ${t} SET is_demo=1`);
  db.setSetting('demo.active', true);
  db.setSetting('company.name', 'KINGDAWEN Publishing House Ltd (DEMO)');
  const je = db.one('SELECT COUNT(*) c FROM journal_entries').c;
  console.log(`Demo data created: ${je} journal entries from ${START} to ${END}.`);
  console.log('\nDemo sign-in accounts (change or remove before live use):');
  console.log(`  admin       / ${ADMIN_DEMO_PASSWORD}   Head Administrator`);
  for (const k of ['fmanager', 'accountant', 'cashier', 'sales', 'viewer']) console.log(`  ${k.padEnd(11)} / ${DEMO_PASSWORD}   ${db.one('SELECT r.name FROM users u JOIN roles r ON r.id=u.role_id WHERE username=?', k).name}`);
}

module.exports = { run, DEMO_PASSWORD, ADMIN_DEMO_PASSWORD };
if (require.main === module) run().catch(e => { console.error('Demo seeding failed:', e.message); console.error(e.stack); process.exit(1); });
