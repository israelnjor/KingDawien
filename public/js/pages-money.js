'use strict';
// Sales, customers/receivables, expenses, suppliers/payables, petty cash, banking.
(() => {
  const { h, money } = PHA;
  const L = () => PHA.state.lookups;
  const PAY = ['cash', 'bank_transfer', 'mobile_money', 'cheque', 'card', 'credit'];
  const dateFilters = (state, onApply, extra = []) => {
    const f = h('input', { type: 'date', value: state.from || '' }), t = h('input', { type: 'date', value: state.to || '' });
    return h('div', { class: 'filters no-print' }, h('div', { class: 'field' }, h('label', null, 'From'), f), h('div', { class: 'field' }, h('label', null, 'To'), t), extra,
      h('button', { class: 'btn primary', onclick: () => { state.from = f.value; state.to = t.value; extra.forEach(e => { const s = e.querySelector('select,input'); if (s) state[s.name] = s.value; }); onApply(); } }, 'Apply'));
  };
  const selFilter = (name, label, options) => h('div', { class: 'field' }, h('label', null, label), h('select', { name }, h('option', { value: '' }, 'All'), options.map(o => h('option', { value: o.value }, o.label))));

  // ======================= SALES =======================
  PHA.pages.sales = async (root, [tab = 'invoices']) => {
    const go = (t) => { location.hash = `#/sales/${t}`; };
    root.replaceChildren(PHA.pageHead('Sales & Revenue', 'Record book sales, printing, contract and distribution income. Posting updates revenue, cash or receivables and stock automatically.',
      PHA.can('sales', 'create') ? h('button', { class: 'btn green', onclick: () => saleForm(() => PHA.pages.sales(root, [tab])) }, '+ New sale / invoice') : null),
      PHA.tabs([{ id: 'invoices', label: 'Sales invoices' }, { id: 'summary', label: 'Sales summaries' }], tab, go), h('div', { id: 'tab' }));
    const body = root.querySelector('#tab');
    if (tab === 'summary') return salesSummary(body);
    const state = { from: PHA.addDays(PHA.today(), -90), to: PHA.today() };
    const load = async () => {
      body.replaceChildren(dateFilters(state, load, [selFilter('status', 'Status', PHA.opts.plain(['posted', 'pending', 'reversed', 'rejected', 'cancelled'])), selFilter('channel', 'Channel', L().channels.map(c => ({ value: c, label: c })))]), PHA.loading());
      const rows = await PHA.get('/api/sales' + PHA.qs(state));
      const reload = () => load();
      body.lastChild.replaceWith(PHA.card(null, PHA.table([
        { key: 'date', label: 'Date', type: 'date' }, { key: 'invoice_no', label: 'Invoice', render: r => h('a', { href: '#', onclick: (e) => { e.preventDefault(); showInvoice(r.id); } }, r.invoice_no) },
        { key: 'customer', label: 'Customer' }, { key: 'channel', label: 'Channel' }, { key: 'payment_method', label: 'Payment', render: r => PHA.label(r.payment_method) },
        { key: 'total', label: 'Total', type: 'money' }, { key: 'amount_paid', label: 'Paid', type: 'money' }, { key: 'balance', label: 'Balance', type: 'money' },
        { key: 'status', label: 'Status', render: PHA.statusBadge, exportValue: r => r.status }, { key: 'created_by_name', label: 'Recorded by' },
        { key: 'act', label: '', sortable: false, noExport: true, render: r => PHA.docActions('sale', r, 'sales', reload) },
      ], rows, { exportModule: 'sales', title: 'Sales invoices', subtitle: `${state.from} to ${state.to}`, searchKeys: ['salesperson', 'notes'],
        footer: (l) => ({ invoice_no: `${l.length} invoices`, total: l.filter(r => r.status === 'posted').reduce((s, r) => s + r.total, 0), amount_paid: l.filter(r => r.status === 'posted').reduce((s, r) => s + r.amount_paid, 0), balance: l.reduce((s, r) => s + r.balance, 0) }) })));
    };
    await load();
  };

  async function salesSummary(body) {
    const state = { from: PHA.yearStart(), to: PHA.today() };
    const load = async () => {
      body.replaceChildren(dateFilters(state, load), PHA.loading());
      const d = await PHA.get('/api/sales-summary' + PHA.qs(state));
      const gp = d.by_title[0] && d.by_title[0].gross_profit !== undefined;
      const t = (key, label, rows) => PHA.card(`By ${label}`, PHA.table([{ key, label: PHA.label(label) }, { key: 'invoices', label: 'Invoices', type: 'number' }, { key: 'units', label: 'Units', type: 'number' }, { key: 'revenue', label: 'Net sales', type: 'money' }, gp ? { key: 'gross_profit', label: 'Gross profit', type: 'money' } : null].filter(Boolean), rows, { exportModule: 'sales', title: `Sales by ${label}`, subtitle: `${d.from} to ${d.to}`, pageSize: 10, footer: l => ({ [key]: 'Total', units: l.reduce((s, r) => s + r.units, 0), revenue: l.reduce((s, r) => s + r.revenue, 0), gross_profit: gp ? l.reduce((s, r) => s + r.gross_profit, 0) : undefined }) }));
      body.lastChild.replaceWith(h('div', null, d.own_only ? h('div', { class: 'notice mb' }, 'Showing your own sales and assigned customers only.') : null,
        PHA.card('Monthly sales', PHA.charts.bars(d.by_month.map(m => m.month), [{ name: 'Net sales', values: d.by_month.map(m => m.revenue), color: '#2E9E6B' }])),
        h('div', { class: 'grid g2 mt' }, t('title', 'title', d.by_title), t('channel', 'channel', d.by_channel), t('customer', 'customer', d.by_customer), t('salesperson', 'salesperson', d.by_salesperson), t('month', 'month', d.by_month))));
    };
    await load();
  }

  function saleForm(done) {
    const lines = [];
    const tbody = h('tbody');
    const totals = h('div', { class: 'totals-box' });
    const f = PHA.form([
      { name: 'date', label: 'Transaction date', type: 'date', value: PHA.today(), required: true },
      { name: 'invoice_no', label: 'Invoice number', placeholder: 'Automatic if left blank' },
      { name: 'customer_id', label: 'Customer', type: 'select', options: () => PHA.opts.list('customers'), required: true, onChange: (v) => { const c = L().customers.find(x => String(x.id) === v); if (c && c.kind && L().channels.includes(c.kind)) f.set('channel', c.kind); } },
      { name: 'channel', label: 'Sales channel', type: 'select', options: L().channels.map(c => ({ value: c, label: c })), required: true },
      { name: 'salesperson', label: 'Responsible salesperson', value: PHA.state.me.user.full_name },
      { name: 'department_id', label: 'Department', type: 'select', options: PHA.opts.list('departments') },
      { name: 'currency', label: 'Currency', type: 'select', placeholder: false, options: L().currencies.map(c => ({ value: c.code, label: `${c.code} – ${c.name}` })), value: 'GHS' },
      { name: 'fx_rate', label: 'Exchange rate to GHS', type: 'number', step: '0.0001', show: v => v.currency !== 'GHS', help: 'Prices are converted to cedis at this rate for posting' },
      { name: 'payment_method', label: 'Payment method', type: 'select', options: PHA.opts.plain(PAY), required: true, value: 'cash', onChange: () => recalc() },
      { name: 'deposit_account_id', label: 'Received into', type: 'select', options: () => PHA.opts.registers(['cash', 'bank', 'mobile_money']), show: v => v.payment_method !== 'credit' || Number(v.amount_paid) > 0 },
      { name: 'amount_paid', label: 'Amount paid now', type: 'money', help: 'Leave blank for full payment. For credit sales enter any deposit received.', onChange: () => recalc() },
      { name: 'due_date', label: 'Due date', type: 'date', show: v => v.payment_method === 'credit', help: 'Defaults to customer payment terms' },
      { name: 'tax_code', label: 'Output tax', type: 'select', options: PHA.opts.tax('output'), placeholder: 'No tax / exempt', onChange: () => recalc() },
      { name: 'notes', label: 'Notes', type: 'textarea', full: true },
      PHA.can('receivables', 'approve') ? { name: 'override_credit_limit', label: 'Allow this sale to exceed the customer credit limit', type: 'checkbox', full: true } : null,
    ].filter(Boolean));
    const revenueAccounts = PHA.opts.accounts(a => a.type === 'revenue' && a.system_key !== 'sales_discounts');
    function addLine(type = 'title') {
      const l = { type };
      const sel = type === 'title' ? h('select', null, h('option', { value: '' }, '— Book —'), PHA.opts.titles().map(o => h('option', { value: o.value }, o.label))) : h('select', null, revenueAccounts.map(o => h('option', { value: o.value }, o.label)));
      const desc = h('input', { placeholder: type === 'title' ? 'ISBN / note (optional)' : 'Description of service', readonly: false });
      const qty = h('input', { type: 'number', min: 1, value: 1, style: { width: '80px' } }), price = h('input', { type: 'number', step: '0.01', style: { width: '110px' } }), disc = h('input', { type: 'number', step: '0.1', min: 0, max: 100, value: 0, style: { width: '70px' } });
      const tot = h('td', { class: 'num' });
      sel.addEventListener('change', () => { if (type === 'title') { const t = L().titles.find(x => String(x.id) === sel.value); if (t) { price.value = t.list_price; desc.value = t.isbn || ''; } } recalc(); });
      [qty, price, disc].forEach(i => i.addEventListener('input', recalc));
      const tr = h('tr', null, h('td', null, PHA.badge(type === 'title' ? 'Book' : 'Service', type === 'title' ? 'blue' : 'neutral')), h('td', null, sel), h('td', null, desc), h('td', null, qty), h('td', null, price), h('td', null, disc), tot,
        h('td', null, h('button', { class: 'btn small danger', type: 'button', onclick: () => { lines.splice(lines.indexOf(l), 1); tr.remove(); recalc(); } }, '✕')));
      Object.assign(l, { sel, desc, qty, price, disc, tot, tr }); lines.push(l); tbody.append(tr); recalc();
    }
    function recalc() {
      let sub = 0, dsc = 0;
      for (const l of lines) { const g = (+l.qty.value || 0) * (+l.price.value || 0); const d = g * (+l.disc.value || 0) / 100; sub += g; dsc += d; l.tot.textContent = money(g - d, { symbol: false }); }
      const v = f.values(); const tr = L().tax_rates.find(t => t.code === v.tax_code); const tax = tr ? (sub - dsc) * tr.rate / 100 : 0; const total = sub - dsc + tax;
      totals.replaceChildren(h('div', null, h('span', null, 'Subtotal'), h('span', null, money(sub))), h('div', null, h('span', null, 'Discount'), h('span', null, money(-dsc))), h('div', null, h('span', null, 'Tax'), h('span', null, money(tax))),
        h('div', { class: 'grand' }, h('span', null, 'Total'), h('span', null, money(total))), v.currency && v.currency !== 'GHS' ? h('div', { class: 'small muted' }, `Amounts in ${v.currency}`) : null);
    }
    addLine('title');
    const body = h('div', null, f.el, h('h3', { class: 'mt' }, 'Items'),
      h('div', { class: 'table-wrap' }, h('table', { class: 'lines-table' }, h('thead', null, h('tr', null, ['Type', 'Book / revenue account', 'Details', 'Qty', 'Unit price', 'Disc %', 'Line total', ''].map(x => h('th', null, x)))), tbody)),
      h('div', { class: 'row mt' }, h('button', { class: 'btn small', type: 'button', onclick: () => addLine('title') }, '+ Book'), h('button', { class: 'btn small', type: 'button', onclick: () => addLine('service') }, '+ Printing / contract / distribution service'), totals));
    const key = PHA.uid();
    PHA.modal({ title: 'Record sale', size: 'wide', body, actions: [{ label: 'Cancel' }, { label: 'Save sale', class: 'green', onClick: async () => {
      const v = f.validate();
      const payload = { ...v, client_key: key, lines: lines.map(l => l.type === 'title' ? { line_type: 'title', title_id: l.sel.value, quantity: l.qty.value, unit_price: l.price.value, discount_pct: l.disc.value } : { line_type: 'service', revenue_account_id: l.sel.value, description: l.desc.value, quantity: l.qty.value, unit_price: l.price.value, discount_pct: l.disc.value }) };
      if (payload.amount_paid === '') delete payload.amount_paid;
      const r = await PHA.post('/api/sales', payload);
      PHA.toast(r.status === 'posted' ? `Invoice ${r.invoice_no} posted to the ledger` : `Invoice ${r.invoice_no} submitted for approval`);
      await PHA.reloadLookups(); done && done();
    } }] });
  }
  PHA.saleForm = saleForm;

  async function showInvoice(id) {
    const i = await PHA.get(`/api/sales/${id}`);
    PHA.modal({ title: `Invoice ${i.invoice_no}`, size: 'wide', body: h('div', null,
      h('div', { class: 'row mb' }, h('div', { class: 'grow' }, h('h2', null, i.company.name), h('div', { class: 'small muted' }, i.company.address, i.company.tin ? ` · TIN ${i.company.tin}` : '')), h('div', { class: 'right' }, h('h2', null, 'INVOICE'), h('div', null, i.invoice_no), PHA.statusBadge(i))),
      h('div', { class: 'grid g2 mb' }, h('div', { class: 'kv' }, h('div', null, 'Bill to'), h('div', null, h('strong', null, i.customer)), h('div', null, 'Channel'), h('div', null, i.channel), h('div', null, 'Salesperson'), h('div', null, i.salesperson || '—')),
        h('div', { class: 'kv' }, h('div', null, 'Invoice date'), h('div', null, PHA.date(i.date)), h('div', null, 'Due date'), h('div', null, PHA.date(i.due_date)), h('div', null, 'Payment'), h('div', null, PHA.label(i.payment_method)), i.currency !== 'GHS' ? [h('div', null, 'Currency'), h('div', null, `${i.currency} @ ${i.fx_rate} (posted in GHS)`)] : null)),
      PHA.table([{ key: 'title', label: 'Item', value: r => r.title || r.description }, { key: 'isbn', label: 'ISBN' }, { key: 'quantity', label: 'Qty', type: 'number' }, { key: 'unit_price', label: 'Unit price', type: 'money' }, { key: 'discount', label: 'Discount', type: 'money' }, { key: 'line_total', label: 'Amount', type: 'money' }], i.lines, { noTools: true, paginate: false }),
      h('div', { class: 'row mt' }, h('div', { class: 'grow small muted' }, i.notes || ''), h('div', { class: 'totals-box' }, h('div', null, h('span', null, 'Subtotal'), h('span', null, money(i.subtotal))), h('div', null, h('span', null, 'Discount'), h('span', null, money(-i.discount))), h('div', null, h('span', null, `Tax ${i.tax_code || ''}`), h('span', null, money(i.tax))), h('div', { class: 'grand' }, h('span', null, 'Total'), h('span', null, money(i.total))), h('div', null, h('span', null, 'Paid'), h('span', null, money(i.amount_paid))), h('div', null, h('strong', null, 'Balance due'), h('strong', null, money(i.balance))))),
      i.cogs !== undefined && i.status === 'posted' ? h('p', { class: 'small muted mt no-print' }, `Cost of books sold: ${money(i.cogs)} · Gross profit: ${money(i.total - i.tax - i.cogs)}`) : null,
      h('div', { class: 'row mt no-print' }, PHA.jeLink(i))),
      actions: [{ label: 'Close' }, PHA.can('sales', 'print') ? { label: 'Print / save PDF', class: 'primary', close: false, onClick: () => { window.print(); return false; } } : null].filter(Boolean) });
  }
  PHA.showInvoice = showInvoice;

  // ======================= CUSTOMERS & RECEIVABLES =======================
  PHA.pages.customers = async (root, [tab = 'customers']) => {
    const go = (t) => { location.hash = `#/customers/${t}`; };
    root.replaceChildren(PHA.pageHead('Customers & Receivables', 'Money owed to the publishing house, customer payments and statements.',
      PHA.can('receivables', 'create') ? h('button', { class: 'btn green', onclick: () => receiptForm(null, () => PHA.pages.customers(root, [tab])) }, '+ Record customer payment') : null,
      PHA.can('receivables', 'create') ? h('button', { class: 'btn', onclick: () => customerForm(null, () => PHA.pages.customers(root, [tab])) }, '+ New customer') : null),
      PHA.tabs([{ id: 'customers', label: 'Customers' }, { id: 'aging', label: 'Outstanding & overdue' }, { id: 'receipts', label: 'Payments received' }], tab, go), h('div', { id: 'tab' }));
    const body = root.querySelector('#tab'); const reload = () => PHA.pages.customers(root, [tab]);
    if (tab === 'customers') {
      const rows = await PHA.get('/api/customers');
      body.replaceChildren(PHA.card(null, PHA.table([{ key: 'name', label: 'Customer', render: r => h('span', null, r.name, ' ', PHA.demoTag(r)) }, { key: 'kind', label: 'Type' }, { key: 'phone', label: 'Phone' }, { key: 'assigned_to', label: 'Assigned to' }, { key: 'payment_terms_days', label: 'Terms (days)', type: 'number' }, { key: 'credit_limit', label: 'Credit limit', type: 'money' }, { key: 'balance', label: 'Balance owed', type: 'money' }, { key: 'is_active', label: 'Status', render: r => PHA.badge(r.is_active ? 'active' : 'inactive') },
        { key: 'act', label: '', sortable: false, noExport: true, render: r => h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, h('button', { class: 'btn small', onclick: () => customerStatement(r) }, 'Statement'), PHA.can('receivables', 'edit') ? h('button', { class: 'btn small', onclick: () => customerForm(r, reload) }, 'Edit') : null) }],
      rows, { exportModule: 'receivables', title: 'Customers', footer: l => ({ name: `${l.length} customers`, balance: l.reduce((s, r) => s + r.balance, 0) }) })));
    } else if (tab === 'aging') {
      const rows = await PHA.get('/api/receivables');
      const b = {}; rows.forEach(r => { b[r.bucket] = (b[r.bucket] || 0) + r.balance; });
      body.replaceChildren(h('div', { class: 'kpis mb' }, ['Current', '1–30', '31–60', '61–90', '90+'].map(k => PHA.kpi(k === 'Current' ? 'Not yet due' : `${k} days overdue`, money(b[k] || 0), { tone: k === 'Current' ? 'green' : k === '90+' ? 'red' : 'amber' }))),
        PHA.card(null, PHA.table([{ key: 'invoice_no', label: 'Invoice', render: r => h('a', { href: '#', onclick: (e) => { e.preventDefault(); showInvoice(r.id); } }, r.invoice_no) }, { key: 'customer', label: 'Customer' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'due_date', label: 'Due', type: 'date' }, { key: 'overdue_days', label: 'Days overdue', type: 'number' }, { key: 'bucket', label: 'Bucket' }, { key: 'total', label: 'Total', type: 'money' }, { key: 'balance', label: 'Outstanding', type: 'money' },
          { key: 'act', label: '', noExport: true, sortable: false, render: r => PHA.can('receivables', 'create') ? h('button', { class: 'btn small green', onclick: () => receiptForm(r, reload) }, 'Receive payment') : '' }],
        rows, { exportModule: 'receivables', title: 'Outstanding customer invoices', sort: 'overdue_days', dir: -1, footer: l => ({ invoice_no: `${l.length} invoices`, balance: l.reduce((s, r) => s + r.balance, 0) }) })));
    } else {
      const rows = await PHA.get('/api/receipts');
      body.replaceChildren(PHA.card(null, PHA.table([{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Receipt' }, { key: 'customer', label: 'Customer' }, { key: 'method', label: 'Method', render: r => PHA.label(r.method) }, { key: 'alloc', label: 'Applied to', value: r => r.allocations.map(a => a.invoice_no).join(', ') }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'status', label: 'Status', render: PHA.statusBadge, exportValue: r => r.status }, { key: 'created_by_name', label: 'Recorded by' },
        { key: 'act', label: '', sortable: false, noExport: true, render: r => h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, PHA.jeLink(r), PHA.docActions('receipt', r, 'receivables', reload)) }],
      rows, { exportModule: 'receivables', title: 'Customer receipts', footer: l => ({ ref: `${l.length} receipts`, amount: l.filter(r => r.status === 'posted').reduce((s, r) => s + r.amount, 0) }) })));
    }
  };
  function customerForm(c, done) {
    PHA.formModal({ title: c ? `Edit ${c.name}` : 'New customer', values: c || { payment_terms_days: 30 }, fields: [
      { name: 'name', label: 'Customer name', required: true, full: true }, { name: 'kind', label: 'Customer type / usual channel', type: 'select', options: L().channels.map(x => ({ value: x, label: x })) },
      { name: 'contact', label: 'Contact person' }, { name: 'phone', label: 'Phone' }, { name: 'email', label: 'Email', type: 'email' }, { name: 'tin', label: 'TIN / Ghana Card' },
      { name: 'payment_terms_days', label: 'Payment terms (days)', type: 'number', min: 0 }, { name: 'credit_limit', label: 'Credit limit (GHS)', type: 'money', help: '0 = no limit' },
      { name: 'assigned_user_id', label: 'Assigned salesperson', type: 'select', options: PHA.opts.list('users', 'full_name'), placeholder: 'Unassigned' },
      { name: 'address', label: 'Address', type: 'textarea', full: true }, { name: 'is_active', label: 'Active', type: 'checkbox', value: c ? !!c.is_active : true }],
      submit: async (v) => { if (c) await PHA.put(`/api/customers/${c.id}`, v); else await PHA.post('/api/customers', v); PHA.toast('Customer saved'); await PHA.reloadLookups(); done(); } });
  }
  function receiptForm(inv, done) {
    PHA.formModal({ title: 'Record customer payment', size: 'narrow', values: inv ? { customer_id: inv.customer_id, invoice_id: inv.id, amount: inv.balance } : {}, fields: [
      { name: 'date', label: 'Date received', type: 'date', value: PHA.today(), required: true }, { name: 'customer_id', label: 'Customer', type: 'select', options: () => PHA.opts.list('customers'), required: true },
      { name: 'amount', label: 'Amount received (GHS)', type: 'money', required: true }, { name: 'method', label: 'Method', type: 'select', options: PHA.opts.plain(PAY.filter(p => p !== 'credit')), required: true, value: 'bank_transfer' },
      { name: 'deposit_account_id', label: 'Deposited into', type: 'select', options: () => PHA.opts.registers(['cash', 'bank', 'mobile_money']), required: true },
      { name: 'invoice_id', label: 'Apply to invoice (optional)', type: 'text', show: () => !!inv, attrs: { readonly: true } }, { name: 'notes', label: 'Notes', full: true }],
      intro: h('p', { class: 'small muted' }, 'Payments are applied to the selected invoice first, then to the oldest open invoices.'),
      submit: async (v) => { const r = await PHA.post('/api/receipts', { ...v, invoice_id: inv ? inv.id : null, client_key: PHA.uid() }); PHA.toast(r.status === 'posted' ? 'Payment posted' : 'Payment submitted for approval'); done(); } });
  }
  async function customerStatement(c) {
    const s = await PHA.get(`/api/customers/${c.id}/statement`);
    PHA.modal({ title: `Customer statement — ${c.name}`, size: 'wide', body: h('div', null, h('div', { class: 'print-only' }, h('h2', null, PHA.state.me.company.name), h('p', null, `Statement for ${c.name} as at ${PHA.date(s.to)}`)),
      h('div', { class: 'kpis mb' }, PHA.kpi('Opening balance', money(s.opening)), PHA.kpi('Closing balance', money(s.closing), { tone: s.closing > 0 ? 'amber' : 'green' }), PHA.kpi('Open invoices', String(s.open_invoices.length))),
      PHA.table([{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Ref' }, { key: 'description', label: 'Description' }, { key: 'debit', label: 'Invoiced', type: 'money' }, { key: 'credit', label: 'Paid', type: 'money' }, { key: 'balance', label: 'Balance', type: 'money' }], s.rows, { search: false, exportModule: 'receivables', title: `Statement ${c.name}`, pageSize: 50 })),
      actions: [{ label: 'Close' }, { label: 'Print', class: 'primary', close: false, onClick: () => { window.print(); return false; } }] });
  }

  // ======================= EXPENSES =======================
  PHA.pages.expenses = async (root) => {
    const state = { from: PHA.addDays(PHA.today(), -90), to: PHA.today() };
    const reload = () => load();
    root.replaceChildren(PHA.pageHead('Expenses', 'Operating and administrative expenses. Each approved expense debits its expense account and credits cash, bank or accounts payable.',
      PHA.can('expenses', 'create') ? h('button', { class: 'btn green', onclick: () => expenseForm(reload) }, '+ Record expense') : null), h('div', { id: 'f' }), h('div', { id: 'b' }));
    async function load() {
      root.querySelector('#f').replaceChildren(dateFilters(state, load, [selFilter('status', 'Status', PHA.opts.plain(['posted', 'pending', 'rejected', 'reversed', 'cancelled'])), selFilter('account_id', 'Category', L().expense_categories.map(a => ({ value: a.id, label: `${a.code} ${a.name}` }))), selFilter('department_id', 'Department', PHA.opts.list('departments'))]));
      const b = root.querySelector('#b'); b.replaceChildren(PHA.loading());
      const rows = await PHA.get('/api/expenses' + PHA.qs(state));
      const posted = rows.filter(r => r.status === 'posted');
      const byCat = {}; posted.forEach(r => { byCat[r.account_name] = (byCat[r.account_name] || 0) + r.total; });
      b.replaceChildren(h('div', { class: 'grid g3 mb' }, PHA.kpi('Posted expenses', money(posted.reduce((s, r) => s + r.total, 0)), { hint: `${posted.length} items` }), PHA.kpi('Awaiting approval', money(rows.filter(r => r.status === 'pending').reduce((s, r) => s + r.total, 0)), { tone: 'amber', hint: `${rows.filter(r => r.status === 'pending').length} items` }), PHA.kpi('Unpaid supplier bills', money(rows.reduce((s, r) => s + (r.outstanding || 0), 0)), { tone: 'red' })),
        Object.keys(byCat).length ? h('div', { class: 'mb' }, PHA.card('Spending by category', PHA.charts.hbars(Object.entries(byCat).sort((a, c) => c[1] - a[1]).slice(0, 8).map(([label, value]) => ({ label, value })), { color: '#1B2A4A' }))) : null,
        PHA.card(null, PHA.table([
          { key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Ref' }, { key: 'account_name', label: 'Category' }, { key: 'description', label: 'Description' }, { key: 'payee', label: 'Supplier / beneficiary', value: r => r.supplier || r.beneficiary || '' },
          { key: 'payment_method', label: 'Paid by', render: r => PHA.label(r.payment_method) }, { key: 'total', label: 'Amount', type: 'money' }, { key: 'responsible', label: 'Responsible' }, { key: 'department', label: 'Dept' },
          { key: 'attachment', label: 'Receipt', noExport: true, render: r => PHA.attachLink(r.attachment_id, r.attachment_name) }, { key: 'status', label: 'Approval', render: r => h('span', { title: r.rejected_reason || '' }, PHA.statusBadge(r)), exportValue: r => r.status },
          { key: 'act', label: '', sortable: false, noExport: true, render: r => h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, PHA.jeLink(r), PHA.docActions('expense', r, 'expenses', reload)) }],
        rows, { exportModule: 'expenses', title: 'Expenses', subtitle: `${state.from} to ${state.to}`, searchKeys: ['supplier_invoice_no'], footer: l => ({ ref: `${l.length} items`, total: l.filter(r => r.status === 'posted').reduce((s, r) => s + r.total, 0) }) })));
    }
    await load();
  };
  function expenseForm(done) {
    const key = PHA.uid();
    const f = PHA.formModal({ title: 'Record expense', submitLabel: 'Save expense', fields: [
      { name: 'date', label: 'Date', type: 'date', value: PHA.today(), required: true }, { name: 'account_id', label: 'Expense category / account', type: 'select', options: L().expense_categories.map(a => ({ value: a.id, label: `${a.code} · ${a.name}` })), required: true },
      { name: 'description', label: 'Description', required: true, full: true },
      { name: 'supplier_id', label: 'Supplier', type: 'select', options: () => PHA.opts.list('suppliers'), placeholder: '— None —' }, { name: 'beneficiary', label: 'Beneficiary (if no supplier)' },
      { name: 'supplier_invoice_no', label: 'Supplier invoice / receipt no.' }, { name: 'amount', label: 'Amount (before tax)', type: 'money', required: true },
      { name: 'currency', label: 'Currency', type: 'select', placeholder: false, options: L().currencies.map(c => ({ value: c.code, label: c.code })), value: 'GHS' }, { name: 'fx_rate', label: 'Exchange rate to GHS', type: 'number', step: '0.0001', show: v => v.currency !== 'GHS' },
      { name: 'input_tax_code', label: 'Input VAT / levies', type: 'select', options: PHA.opts.tax('input'), placeholder: 'None' }, { name: 'wht_code', label: 'Withholding tax deducted', type: 'select', options: PHA.opts.tax('withholding'), placeholder: 'None' },
      { name: 'payment_method', label: 'Payment method', type: 'select', options: PHA.opts.plain(['cash', 'bank_transfer', 'mobile_money', 'cheque', 'card', 'petty_cash', 'credit']), required: true, value: 'bank_transfer', help: '"Credit" records a supplier bill (accounts payable)' },
      { name: 'pay_account_id', label: 'Paid from', type: 'select', options: () => PHA.opts.registers(), show: v => v.payment_method !== 'credit' },
      { name: 'due_date', label: 'Bill due date', type: 'date', show: v => v.payment_method === 'credit' },
      { name: 'responsible', label: 'Person responsible', value: PHA.state.me.user.full_name }, { name: 'department_id', label: 'Department', type: 'select', options: PHA.opts.list('departments') },
      { name: 'receipt', label: 'Supporting receipt / invoice (PDF or image, max 5 MB)', type: 'file', full: true },
      { name: 'confirm_duplicate', label: 'This is not a duplicate of an existing expense', type: 'checkbox', full: true }],
      submit: async (v) => {
        const attachment_id = await PHA.upload(v.receipt, 'expenses'); delete v.receipt;
        const r = await PHA.post('/api/expenses', { ...v, attachment_id, client_key: key });
        PHA.toast(r.status === 'posted' ? 'Expense posted to the ledger' : 'Expense submitted for approval'); PHA.refreshBadge(); done();
      } });
    return f;
  }

  // ======================= SUPPLIERS & PAYABLES =======================
  PHA.pages.suppliers = async (root, [tab = 'bills']) => {
    const go = (t) => { location.hash = `#/suppliers/${t}`; };
    const canSee = PHA.scope('supplier_payments');
    root.replaceChildren(PHA.pageHead('Suppliers & Payables', 'Supplier bills, due dates, payments and statements.',
      PHA.can('payables', 'create') && canSee ? h('button', { class: 'btn green', onclick: () => payForm(null, () => PHA.pages.suppliers(root, [tab])) }, '+ Pay supplier') : null,
      PHA.can('payables', 'create') ? h('button', { class: 'btn', onclick: () => supplierForm(null, () => PHA.pages.suppliers(root, [tab])) }, '+ New supplier') : null),
      PHA.tabs([{ id: 'bills', label: 'Outstanding bills', show: canSee }, { id: 'payments', label: 'Payment history', show: canSee }, { id: 'suppliers', label: 'Suppliers' }], tab, go), h('div', { id: 'tab' }));
    const body = root.querySelector('#tab'); const reload = () => PHA.pages.suppliers(root, [tab]);
    if (!canSee && tab !== 'suppliers') return go('suppliers');
    if (tab === 'suppliers') {
      const rows = await PHA.get('/api/suppliers');
      body.replaceChildren(PHA.card(null, PHA.table([{ key: 'name', label: 'Supplier', render: r => h('span', null, r.name, ' ', PHA.demoTag(r)) }, { key: 'kind', label: 'Type' }, { key: 'phone', label: 'Phone' }, { key: 'email', label: 'Email' }, { key: 'payment_terms_days', label: 'Terms', type: 'number' }, { key: 'open_bills', label: 'Open bills', type: 'number' }, { key: 'balance', label: 'Balance owed', type: 'money' },
        { key: 'act', label: '', sortable: false, noExport: true, render: r => h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, canSee ? h('button', { class: 'btn small', onclick: () => supplierStatement(r) }, 'Statement') : null, PHA.can('payables', 'edit') ? h('button', { class: 'btn small', onclick: () => supplierForm(r, reload) }, 'Edit') : null) }], rows, { exportModule: 'payables', title: 'Suppliers' })));
    } else if (tab === 'bills') {
      const rows = await PHA.get('/api/payables');
      const b = {}; rows.forEach(r => { b[r.bucket] = (b[r.bucket] || 0) + r.outstanding; });
      body.replaceChildren(h('div', { class: 'kpis mb' }, ['Current', '1–30', '31–60', '61–90', '90+'].map(k => PHA.kpi(k === 'Current' ? 'Not yet due' : `${k} days overdue`, money(b[k] || 0), { tone: k === 'Current' ? 'green' : 'amber' }))),
        PHA.card(null, PHA.table([{ key: 'ref', label: 'Bill' }, { key: 'supplier', label: 'Supplier' }, { key: 'description', label: 'Description' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'due_date', label: 'Due', type: 'date' }, { key: 'overdue_days', label: 'Days overdue', type: 'number' }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'amount_paid', label: 'Paid', type: 'money' }, { key: 'outstanding', label: 'Outstanding', type: 'money' },
          { key: 'act', label: '', sortable: false, noExport: true, render: r => PHA.can('payables', 'create') ? h('button', { class: 'btn small green', onclick: () => payForm(r, reload) }, 'Pay') : '' }], rows, { exportModule: 'payables', title: 'Outstanding supplier bills', footer: l => ({ ref: `${l.length} bills`, outstanding: l.reduce((s, r) => s + r.outstanding, 0) }) })));
    } else {
      const rows = await PHA.get('/api/supplier-payments');
      body.replaceChildren(PHA.card(null, PHA.table([{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Payment' }, { key: 'supplier', label: 'Supplier' }, { key: 'method', label: 'Method', render: r => PHA.label(r.method) }, { key: 'alloc', label: 'Bills paid', value: r => r.allocations.map(a => a.ref).join(', ') }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'status', label: 'Status', render: PHA.statusBadge, exportValue: r => r.status }, { key: 'created_by_name', label: 'By' },
        { key: 'act', label: '', sortable: false, noExport: true, render: r => h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, PHA.jeLink(r), PHA.docActions('supplier_payment', r, 'payables', reload)) }], rows, { exportModule: 'payables', title: 'Supplier payments' })));
    }
  };
  function supplierForm(s, done) {
    PHA.formModal({ title: s ? `Edit ${s.name}` : 'New supplier', values: s || { payment_terms_days: 30 }, fields: [
      { name: 'name', label: 'Supplier name', required: true, full: true }, { name: 'kind', label: 'Type (printer, paper, utility…)' }, { name: 'contact', label: 'Contact person' }, { name: 'phone', label: 'Phone' }, { name: 'email', label: 'Email', type: 'email' },
      { name: 'tin', label: 'TIN' }, { name: 'payment_terms_days', label: 'Payment terms (days)', type: 'number' }, { name: 'address', label: 'Address', type: 'textarea', full: true }, { name: 'is_active', label: 'Active', type: 'checkbox', value: s ? !!s.is_active : true }],
      submit: async (v) => { if (s) await PHA.put(`/api/suppliers/${s.id}`, v); else await PHA.post('/api/suppliers', v); PHA.toast('Supplier saved'); await PHA.reloadLookups(); done(); } });
  }
  function payForm(bill, done) {
    PHA.formModal({ title: 'Pay supplier', size: 'narrow', values: bill ? { supplier_id: bill.supplier_id, amount: bill.outstanding } : {}, fields: [
      { name: 'date', label: 'Payment date', type: 'date', value: PHA.today(), required: true }, { name: 'supplier_id', label: 'Supplier', type: 'select', options: () => PHA.opts.list('suppliers'), required: true },
      { name: 'amount', label: 'Amount (GHS)', type: 'money', required: true }, { name: 'method', label: 'Method', type: 'select', options: PHA.opts.plain(['bank_transfer', 'cheque', 'mobile_money', 'cash', 'card']), value: 'bank_transfer', required: true },
      { name: 'pay_account_id', label: 'Paid from', type: 'select', options: () => PHA.opts.registers(['bank', 'cash', 'mobile_money']), required: true }, { name: 'notes', label: 'Notes / cheque no.', full: true }],
      intro: bill ? h('p', { class: 'small muted' }, `Paying ${bill.ref}: ${bill.description}`) : h('p', { class: 'small muted' }, 'Payment is applied to the oldest open bills first.'),
      submit: async (v) => { const r = await PHA.post('/api/supplier-payments', { ...v, bill_type: bill && bill.type, bill_id: bill && bill.id, client_key: PHA.uid() }); PHA.toast(r.status === 'posted' ? 'Payment posted' : 'Payment submitted for approval'); PHA.refreshBadge(); done(); } });
  }
  async function supplierStatement(s) {
    const d = await PHA.get(`/api/suppliers/${s.id}/statement`);
    PHA.modal({ title: `Supplier statement — ${s.name}`, size: 'wide', body: h('div', null, h('div', { class: 'kpis mb' }, PHA.kpi('Opening balance', money(d.opening)), PHA.kpi('Closing balance (we owe)', money(d.closing), { tone: d.closing > 0 ? 'amber' : 'green' })),
      PHA.table([{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Ref' }, { key: 'description', label: 'Description' }, { key: 'credit', label: 'Billed', type: 'money' }, { key: 'debit', label: 'Paid', type: 'money' }, { key: 'balance', label: 'Balance', type: 'money' }], d.rows, { search: false, exportModule: 'payables', title: `Supplier statement ${s.name}`, pageSize: 50 })),
      actions: [{ label: 'Close' }, { label: 'Print', class: 'primary', close: false, onClick: () => { window.print(); return false; } }] });
  }

  // ======================= PETTY CASH =======================
  PHA.pages.pettycash = async (root, [tab = 'book']) => {
    const go = (t) => { location.hash = `#/pettycash/${t}`; };
    const state = { from: PHA.addDays(PHA.today(), -60), to: PHA.today() };
    const reload = () => PHA.pages.pettycash(root, [tab]);
    const d = await PHA.get('/api/pettycash' + PHA.qs(state));
    const canTop = PHA.can('pettycash', 'approve') || PHA.can('banking', 'create');
    root.replaceChildren(PHA.pageHead('Petty Cash', 'Small cash payments with vouchers, authorisation, receipts and reconciliation.',
      PHA.can('pettycash', 'create') ? h('button', { class: 'btn green', onclick: () => voucherForm('disbursement', d, reload) }, '+ Disbursement voucher') : null,
      PHA.can('pettycash', 'create') && canTop ? h('button', { class: 'btn', onclick: () => voucherForm('replenishment', d, reload) }, '+ Replenish') : null,
      PHA.can('pettycash', 'create') && d.balance !== null ? h('button', { class: 'btn', onclick: () => countForm(d, reload) }, 'Count & reconcile') : null),
      h('div', { class: 'kpis mb' }, PHA.kpi('Petty cash balance', d.balance === null ? 'Restricted' : money(d.balance), { tone: 'green' }), PHA.kpi('Imprest float', money(d.float)), PHA.kpi('Suggested replenishment', d.suggested_replenishment === null ? '—' : money(d.suggested_replenishment), { tone: 'amber' }), PHA.kpi('Vouchers pending', String(d.vouchers.filter(v => v.status === 'pending').length))),
      PHA.tabs([{ id: 'book', label: 'Petty cash book' }, { id: 'vouchers', label: 'Vouchers' }, { id: 'report', label: 'Expenditure report' }, { id: 'counts', label: 'Reconciliations' }], tab, go), h('div', { id: 'tab' }));
    const body = root.querySelector('#tab');
    if (tab === 'book') body.replaceChildren(PHA.card(null, h('p', { class: 'small muted' }, `Opening balance ${PHA.date(state.from)}: ${money(d.opening)} · Closing: ${money(d.closing)}`),
      PHA.table([{ key: 'date', label: 'Date', type: 'date' }, { key: 'voucher', label: 'Voucher', value: r => r.voucher || r.je_ref }, { key: 'description', label: 'Description' }, { key: 'recipient', label: 'Paid to' }, { key: 'authorized_by', label: 'Authorised by' }, { key: 'received', label: 'Received', type: 'money' }, { key: 'paid', label: 'Paid', type: 'money' }, { key: 'balance', label: 'Balance', type: 'money' }],
        d.book, { exportModule: 'pettycash', title: 'Petty cash book', subtitle: `${state.from} to ${state.to}`, paginate: false, footer: l => ({ description: 'Totals', received: l.reduce((s, r) => s + r.received, 0), paid: l.reduce((s, r) => s + r.paid, 0) }) })));
    else if (tab === 'vouchers') body.replaceChildren(PHA.card(null, PHA.table([{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Voucher' }, { key: 'type', label: 'Type', render: r => PHA.badge(r.type, r.type === 'disbursement' ? 'neutral' : 'blue') }, { key: 'description', label: 'Description' }, { key: 'account_name', label: 'Category' }, { key: 'recipient', label: 'Received by' }, { key: 'authorized_by', label: 'Authorised by' }, { key: 'amount', label: 'Amount', type: 'money' },
      { key: 'att', label: 'Receipt', noExport: true, render: r => PHA.attachLink(r.attachment_id, r.attachment_name) }, { key: 'status', label: 'Status', render: PHA.statusBadge, exportValue: r => r.status }, { key: 'created_by_name', label: 'By' },
      { key: 'act', label: '', sortable: false, noExport: true, render: r => PHA.docActions('pettycash', r, 'pettycash', reload) }], d.vouchers, { exportModule: 'pettycash', title: 'Petty cash vouchers' })));
    else if (tab === 'report') body.replaceChildren(h('div', { class: 'grid g2' }, PHA.card('Expenditure by category', d.by_category.length ? PHA.charts.donut(d.by_category.map(c => ({ label: c.category, value: c.total }))) : h('p', { class: 'muted' }, 'No disbursements in this period.')),
      PHA.card('Summary', PHA.table([{ key: 'category', label: 'Category' }, { key: 'n', label: 'Vouchers', type: 'number' }, { key: 'total', label: 'Total', type: 'money' }], d.by_category, { exportModule: 'pettycash', title: 'Petty cash expenditure report', subtitle: `${state.from} to ${state.to}`, footer: l => ({ category: 'Total', total: l.reduce((s, r) => s + r.total, 0) }) }))));
    else body.replaceChildren(PHA.card(null, PHA.table([{ key: 'date', label: 'Date', type: 'date' }, { key: 'book_balance', label: 'Book balance', type: 'money' }, { key: 'counted', label: 'Cash counted', type: 'money' }, { key: 'variance', label: 'Variance', type: 'money' }, { key: 'res', label: 'Result', render: r => PHA.badge(r.variance === 0 ? 'Agreed' : r.journal_entry_id ? 'Variance posted' : 'Variance noted', r.variance === 0 ? 'green' : 'amber') }, { key: 'notes', label: 'Notes' }, { key: 'counted_by', label: 'Counted by' }], d.counts, { exportModule: 'pettycash', title: 'Petty cash reconciliations' })));
  };
  function voucherForm(type, d, done) {
    const isD = type === 'disbursement';
    PHA.formModal({ title: isD ? 'Petty cash disbursement voucher' : 'Replenish petty cash', intro: d.balance !== null ? h('p', { class: 'notice mb' }, `Current petty cash balance: ${money(d.balance)}${!isD ? ` · Suggested top-up to float: ${money(d.suggested_replenishment)}` : ''}`) : null,
      values: !isD ? { amount: d.suggested_replenishment || '' } : {}, fields: [
        { name: 'date', label: 'Date', type: 'date', value: PHA.today(), required: true }, { name: 'amount', label: 'Amount (GHS)', type: 'money', required: true },
        { name: 'description', label: 'Description / purpose', required: true, full: true },
        isD ? { name: 'account_id', label: 'Expense category', type: 'select', options: L().expense_categories.map(a => ({ value: a.id, label: `${a.code} · ${a.name}` })), required: true } : { name: 'source_account_id', label: 'Cash drawn from', type: 'select', options: () => PHA.opts.registers(['bank', 'cash', 'mobile_money']), required: true },
        isD ? { name: 'recipient', label: 'Person receiving the money', required: true } : null, { name: 'authorized_by', label: 'Authorised by', required: isD },
        isD ? { name: 'department_id', label: 'Department', type: 'select', options: PHA.opts.list('departments') } : null,
        isD ? { name: 'receipt', label: 'Receipt attachment (PDF or image)', type: 'file', full: true } : null].filter(Boolean),
      submit: async (v) => { const attachment_id = await PHA.upload(v.receipt, 'pettycash'); delete v.receipt; const r = await PHA.post('/api/pettycash', { ...v, type, attachment_id, client_key: PHA.uid() }); PHA.toast(r.status === 'posted' ? 'Voucher posted; balance updated' : 'Voucher submitted for approval'); PHA.refreshBadge(); done(); } });
  }
  function countForm(d, done) {
    PHA.formModal({ title: 'Petty cash count & reconciliation', size: 'narrow', intro: h('p', { class: 'notice mb' }, `Book balance: ${money(d.balance)}. Count the notes and coins in the cash box and enter the total.`), fields: [
      { name: 'date', label: 'Count date', type: 'date', value: PHA.today(), required: true }, { name: 'counted', label: 'Cash counted (GHS)', type: 'money', required: true }, { name: 'notes', label: 'Notes / explanation of any difference', type: 'textarea', full: true },
      PHA.can('pettycash', 'approve') ? { name: 'post_variance', label: 'Post any difference to Cash Over/Short', type: 'checkbox', full: true } : null].filter(Boolean),
      submit: async (v) => { const r = await PHA.post('/api/pettycash/count', v); PHA.toast(r.variance === 0 ? 'Petty cash agrees with the book balance' : `Variance of ${money(r.variance)} recorded${r.posted ? ' and posted' : ''}`, r.variance === 0 ? 'ok' : 'warn'); done(); } });
  }

  // ======================= BANKING =======================
  PHA.pages.banking = async (root, [tab = 'accounts']) => {
    const go = (t) => { location.hash = `#/banking/${t}`; };
    const d = await PHA.get('/api/banking');
    const reload = () => PHA.pages.banking(root, [tab]);
    root.replaceChildren(PHA.pageHead('Banking & Cash', 'Bank accounts, cash and mobile money: deposits, withdrawals, transfers and reconciliation.',
      PHA.can('banking', 'create') ? h('button', { class: 'btn green', onclick: () => txnForm(d, reload) }, '+ Bank / cash transaction') : null,
      PHA.can('banking', 'edit') ? h('button', { class: 'btn', onclick: () => bankAccountForm(null, reload) }, '+ Add bank account') : null),
      h('div', { class: 'kpis mb' }, d.totals.cash !== null ? PHA.kpi('Cash (on hand + petty)', money(d.totals.cash)) : null, d.totals.bank !== null ? PHA.kpi('Bank & mobile money', money(d.totals.bank), { tone: 'green' }) : null, d.totals.cash !== null && d.totals.bank !== null ? PHA.kpi('Total cash position', money(d.totals.cash + d.totals.bank), { tone: 'green' }) : null),
      PHA.tabs([{ id: 'accounts', label: 'Accounts' }, { id: 'transactions', label: 'Transactions' }, { id: 'reconcile', label: 'Bank reconciliation', show: PHA.can('banking', 'edit') }], tab, go), h('div', { id: 'tab' }));
    const body = root.querySelector('#tab');
    if (tab === 'accounts') body.replaceChildren(PHA.card(null, PHA.table([{ key: 'name', label: 'Account' }, { key: 'kind', label: 'Type', render: r => PHA.label(r.kind) }, { key: 'bank_name', label: 'Bank' }, { key: 'account_number', label: 'Account no.' }, { key: 'gl', label: 'Ledger account', value: r => `${r.gl_code} ${r.gl_name}` }, { key: 'balance', label: 'Balance', type: 'money', render: r => r.visible ? money(r.balance, { symbol: false }) : h('span', { class: 'muted' }, 'Restricted') },
      { key: 'last', label: 'Last reconciled', value: r => r.last_reconciled ? r.last_reconciled.statement_date : '', render: r => r.last_reconciled ? PHA.date(r.last_reconciled.statement_date) : '—' }, { key: 'uncleared', label: 'Uncleared items', type: 'number' },
      { key: 'act', label: '', noExport: true, sortable: false, render: r => h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, r.visible && PHA.can('journal', 'view') ? h('a', { class: 'btn small', href: `#/journal/ledger/${r.gl_account_id}` }, 'Transactions') : null, PHA.can('banking', 'edit') && r.kind !== 'petty_cash' ? h('button', { class: 'btn small', onclick: () => bankAccountForm(r, reload) }, 'Edit') : null) }], d.registers, { exportModule: 'banking', title: 'Bank & cash accounts', search: false })));
    else if (tab === 'transactions') body.replaceChildren(PHA.card(null, PHA.table([{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Ref' }, { key: 'type', label: 'Type', render: r => PHA.badge(r.type, 'blue') }, { key: 'account', label: 'Account' }, { key: 'other', label: 'To / contra', value: r => r.to_account || r.counter_account || '' }, { key: 'description', label: 'Description' }, { key: 'payee', label: 'Payee' }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'status', label: 'Status', render: PHA.statusBadge, exportValue: r => r.status },
      { key: 'act', label: '', sortable: false, noExport: true, render: r => h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, PHA.jeLink(r), PHA.docActions('bank', r, 'banking', reload)) }], d.transactions, { exportModule: 'banking', title: 'Bank & cash transactions' })));
    else reconcile(body, d.registers.filter(r => r.visible && r.kind !== 'petty_cash'), reload);
  };
  function txnForm(d, done) {
    const regs = PHA.opts.registers();
    PHA.formModal({ title: 'Bank / cash transaction', fields: [
      { name: 'date', label: 'Date', type: 'date', value: PHA.today(), required: true },
      { name: 'type', label: 'Transaction type', type: 'select', required: true, options: [['deposit', 'Deposit (money in)'], ['withdrawal', 'Withdrawal (money out)'], ['transfer', 'Transfer between accounts'], ['receipt', 'Other cash receipt'], ['payment', 'Other cash payment'], ['charge', 'Bank charges'], ['interest', 'Interest received']].map(([value, label]) => ({ value, label })) },
      { name: 'bank_account_id', label: 'Account', type: 'select', options: regs, required: true }, { name: 'to_bank_account_id', label: 'Transfer to', type: 'select', options: regs, show: v => v.type === 'transfer' },
      { name: 'counter_account_id', label: 'What is it for? (contra ledger account)', type: 'select', options: PHA.opts.accounts(a => !['1110', '1120', '1130', '1140', '1150'].includes(a.code) && !['ar', 'ap'].includes(a.system_key)), show: v => !['transfer', 'charge', 'interest'].includes(v.type), help: 'e.g. Loans Payable for a loan drawdown, Share Capital for capital injected, Equipment for an asset purchase' },
      { name: 'amount', label: 'Amount (GHS)', type: 'money', required: true }, { name: 'description', label: 'Description', required: true }, { name: 'payee', label: 'Payee / payer' }, { name: 'cheque_no', label: 'Cheque / reference no.' }],
      submit: async (v) => { const r = await PHA.post('/api/bank-txns', { ...v, client_key: PHA.uid() }); PHA.toast(r.status === 'posted' ? 'Transaction posted' : 'Transaction submitted for approval'); PHA.refreshBadge(); done(); } });
  }
  function bankAccountForm(r, done) {
    PHA.formModal({ title: r ? `Edit ${r.name}` : 'Add bank / cash account', size: 'narrow', values: r || { kind: 'bank' }, fields: [
      { name: 'name', label: 'Account name', required: true, full: true }, { name: 'kind', label: 'Type', type: 'select', options: [{ value: 'bank', label: 'Bank account' }, { value: 'mobile_money', label: 'Mobile money' }, { value: 'cash', label: 'Cash' }], required: true, attrs: r ? { disabled: true } : {} },
      { name: 'bank_name', label: 'Bank / provider' }, { name: 'account_number', label: 'Account number' }, { name: 'branch', label: 'Branch' }, { name: 'is_active', label: 'Active', type: 'checkbox', value: r ? !!r.is_active : true }],
      intro: !r ? h('p', { class: 'small muted' }, 'A matching ledger account is created automatically under Cash and Cash Equivalents.') : null,
      submit: async (v) => { await PHA.post('/api/bank-accounts', { ...v, id: r && r.id, kind: r ? r.kind : v.kind }); PHA.toast('Account saved'); await PHA.reloadLookups(); done(); } });
  }
  async function reconcile(body, regs, done) {
    const sel = h('select', null, regs.map(r => h('option', { value: r.id }, r.name)));
    const asOf = h('input', { type: 'date', value: PHA.addDays(PHA.today().slice(0, 7) + '-01', -1) });
    const area = h('div');
    body.replaceChildren(PHA.card(null, h('div', { class: 'filters' }, h('div', { class: 'field' }, h('label', null, 'Account'), sel), h('div', { class: 'field' }, h('label', null, 'Statement date'), asOf), h('button', { class: 'btn primary', onclick: load }, 'Load')), area));
    async function load() {
      const d = await PHA.get(`/api/bank-accounts/${sel.value}/reconcile?as_of=${asOf.value}`);
      const checks = new Map(); const stmt = h('input', { type: 'number', step: '0.01', placeholder: 'Closing balance per bank statement' });
      const summary = h('div', { class: 'totals-box' });
      const calc = () => { let s = d.cleared_balance; for (const [l, c] of checks) if (c.checked) s += l.debit - l.credit; const diff = (+stmt.value || 0) - s;
        summary.replaceChildren(h('div', null, h('span', null, 'Previously cleared'), h('span', null, money(d.cleared_balance))), h('div', null, h('span', null, 'Cleared balance'), h('span', null, money(s))), h('div', null, h('span', null, 'Statement balance'), h('span', null, money(+stmt.value || 0))), h('div', { class: 'grand' }, h('span', null, 'Difference'), h('span', { class: Math.abs(diff) < 0.005 ? 'pos' : 'neg' }, money(diff)))); };
      stmt.addEventListener('input', calc);
      const rows = d.uncleared.map(l => { const c = h('input', { type: 'checkbox', onchange: calc }); checks.set(l, c); return h('tr', null, h('td', null, c), h('td', null, PHA.date(l.date)), h('td', null, l.ref), h('td', null, l.description), h('td', { class: 'num' }, l.debit ? money(l.debit, { symbol: false }) : ''), h('td', { class: 'num' }, l.credit ? money(l.credit, { symbol: false }) : '')); });
      const all = h('input', { type: 'checkbox', onchange: (e) => { for (const c of checks.values()) c.checked = e.target.checked; calc(); } });
      const allow = h('input', { type: 'checkbox' });
      area.replaceChildren(h('div', { class: 'kpis mb' }, PHA.kpi('Book balance at date', money(d.book_balance)), PHA.kpi('Uncleared items', String(d.uncleared.length))),
        h('div', { class: 'row mb' }, h('div', { class: 'field' }, h('label', null, 'Statement closing balance'), stmt), summary),
        h('p', { class: 'small muted' }, 'Tick each item that appears on the bank statement. Items not on the statement remain outstanding (e.g. unpresented cheques, deposits in transit).'),
        h('div', { class: 'table-wrap', style: { maxHeight: '420px', overflow: 'auto' } }, h('table', null, h('thead', null, h('tr', null, h('th', null, all), ['Date', 'Ref', 'Description'].map(x => h('th', null, x)), h('th', { class: 'num' }, 'Money in'), h('th', { class: 'num' }, 'Money out'))), h('tbody', null, rows))),
        h('div', { class: 'row mt' }, h('label', { class: 'check' }, allow, 'Save even if there is a difference'), h('span', { class: 'spacer' }), h('button', { class: 'btn green', onclick: async () => {
          try { const ids = [...checks].filter(([, c]) => c.checked).map(([l]) => l.id); const r = await PHA.post(`/api/bank-accounts/${sel.value}/reconcile`, { statement_date: asOf.value, statement_balance: stmt.value, cleared_line_ids: ids, allow_difference: allow.checked }); PHA.toast(r.difference === 0 ? 'Reconciliation complete – balanced' : `Saved with difference ${money(r.difference)}`, r.difference === 0 ? 'ok' : 'warn'); load(); } catch (e) { PHA.toast(e.message, 'error'); }
        } }, 'Save reconciliation')),
        d.history.length ? h('div', { class: 'mt' }, h('h3', null, 'Reconciliation history'), PHA.table([{ key: 'statement_date', label: 'Statement date', type: 'date' }, { key: 'statement_balance', label: 'Statement', type: 'money' }, { key: 'cleared_balance', label: 'Cleared', type: 'money' }, { key: 'book_balance', label: 'Book', type: 'money' }, { key: 'difference', label: 'Difference', type: 'money' }, { key: 'status', label: 'Status', type: 'badge' }, { key: 'by_name', label: 'By' }], d.history, { search: false, pageSize: 10 })) : null);
      calc();
    }
    if (regs.length) load(); else area.replaceChildren(h('p', { class: 'muted' }, 'No accounts available.'));
  }
})();
