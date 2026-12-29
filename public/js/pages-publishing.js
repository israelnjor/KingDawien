'use strict';
// Inventory & production costs, authors & royalties.
(() => {
  const { h, money } = PHA;
  const L = () => PHA.state.lookups;

  // ======================= INVENTORY =======================
  PHA.pages.inventory = async (root, [tab = 'titles', id]) => {
    const go = (t) => { location.hash = `#/inventory/${t}`; };
    const reload = () => PHA.pages.inventory(root, [tab]);
    root.replaceChildren(PHA.pageHead('Inventory & Production', 'Book titles, print runs, stock movements and valuation (weighted average cost).',
      PHA.can('inventory', 'create') ? h('button', { class: 'btn green', onclick: () => printRunForm(reload) }, '+ Record print run') : null,
      PHA.can('inventory', 'create') ? h('button', { class: 'btn', onclick: () => adjustForm(reload) }, '+ Stock adjustment') : null,
      PHA.can('inventory', 'create') ? h('button', { class: 'btn', onclick: () => titleForm(null, reload) }, '+ New title') : null),
      PHA.tabs([{ id: 'titles', label: 'Titles & stock' }, { id: 'printruns', label: 'Print runs & production costs' }, { id: 'adjustments', label: 'Complimentary, damaged & adjustments' }], tab, go), h('div', { id: 'tab' }));
    const body = root.querySelector('#tab');
    if (tab === 'titles') {
      const rows = await PHA.get('/api/titles');
      const val = rows.reduce((s, r) => s + (r.stock_value || 0), 0);
      body.replaceChildren(h('div', { class: 'kpis mb' }, PHA.kpi('Titles', String(rows.length)), PHA.kpi('Copies in stock', PHA.num(rows.reduce((s, r) => s + r.qty_on_hand, 0))), rows[0] && rows[0].stock_value !== null ? PHA.kpi('Stock value (cost)', money(val), { tone: 'green' }) : null, PHA.kpi('Retail value', money(rows.reduce((s, r) => s + r.qty_on_hand * r.list_price, 0))), PHA.kpi('Low stock titles', String(rows.filter(r => r.low_stock).length), { tone: 'amber' })),
        PHA.card(null, PHA.table([{ key: 'title', label: 'Title', render: r => h('span', null, h('a', { href: '#', onclick: (e) => { e.preventDefault(); movements(r); } }, r.title), ' ', PHA.demoTag(r)) }, { key: 'isbn', label: 'ISBN' }, { key: 'edition', label: 'Edition' }, { key: 'author', label: 'Author' }, { key: 'category', label: 'Category' }, { key: 'list_price', label: 'List price', type: 'money' },
          { key: 'qty_on_hand', label: 'On hand', type: 'number', render: r => h('span', { class: r.low_stock ? 'neg' : '' }, PHA.num(r.qty_on_hand)) }, { key: 'avg_cost', label: 'Avg unit cost', type: 'money' }, { key: 'stock_value', label: 'Stock value', type: 'money' },
          { key: 'act', label: '', sortable: false, noExport: true, render: r => h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, h('button', { class: 'btn small', onclick: () => movements(r) }, 'Stock card'), PHA.can('inventory', 'edit') ? h('button', { class: 'btn small', onclick: () => titleForm(r, reload) }, 'Edit') : null) }],
        rows, { exportModule: 'inventory', title: 'Titles and stock', footer: l => ({ title: `${l.length} titles`, qty_on_hand: PHA.num(l.reduce((s, r) => s + r.qty_on_hand, 0)), stock_value: l.reduce((s, r) => s + (r.stock_value || 0), 0) }) })));
    } else if (tab === 'printruns') {
      const rows = await PHA.get('/api/print-runs');
      body.replaceChildren(PHA.card(null, PHA.table([{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Ref' }, { key: 'title', label: 'Title' }, { key: 'edition', label: 'Edition' }, { key: 'supplier', label: 'Printer' }, { key: 'quantity', label: 'Copies', type: 'number' }, { key: 'printing_cost', label: 'Printing cost', type: 'money' }, { key: 'other_cost', label: 'Other production', type: 'money' }, { key: 'total_cost', label: 'Total cost', type: 'money' }, { key: 'unit_cost', label: 'Unit cost', type: 'money' }, { key: 'payment_method', label: 'Payment', render: r => PHA.label(r.payment_method) },
        { key: 'status', label: 'Status', render: PHA.statusBadge, exportValue: r => r.status }, { key: 'act', label: '', sortable: false, noExport: true, render: r => h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, PHA.jeLink(r), PHA.docActions('print_run', r, 'inventory', reload)) }],
      rows, { exportModule: 'inventory', title: 'Print runs', footer: l => ({ ref: `${l.length} runs`, quantity: PHA.num(l.reduce((s, r) => s + r.quantity, 0)), total_cost: l.filter(r => r.status === 'posted').reduce((s, r) => s + r.total_cost, 0) }) })));
    } else {
      const rows = await PHA.get('/api/stock-adjustments');
      body.replaceChildren(PHA.card(null, PHA.table([{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Ref' }, { key: 'title', label: 'Title' }, { key: 'type', label: 'Type', render: r => PHA.badge(r.type, 'blue') }, { key: 'qty', label: 'Qty', type: 'number' }, { key: 'reason', label: 'Reason' }, { key: 'status', label: 'Status', render: PHA.statusBadge, exportValue: r => r.status }, { key: 'created_by_name', label: 'By' },
        { key: 'act', label: '', sortable: false, noExport: true, render: r => h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, PHA.jeLink(r), PHA.docActions('stock_adjustment', r, 'inventory', reload)) }], rows, { exportModule: 'inventory', title: 'Stock adjustments' })));
    }
  };
  function titleForm(t, done) {
    PHA.formModal({ title: t ? `Edit ${t.title}` : 'New book title', values: t || {}, fields: [
      { name: 'title', label: 'Title', required: true, full: true }, { name: 'isbn', label: 'ISBN or product code' }, { name: 'edition', label: 'Edition' },
      { name: 'author_id', label: 'Author', type: 'select', options: () => PHA.opts.list('authors') }, { name: 'category', label: 'Category' },
      { name: 'list_price', label: 'List / selling price (GHS)', type: 'money', required: true }, { name: 'reorder_level', label: 'Reorder level (copies)', type: 'number', min: 0 },
      { name: 'department_id', label: 'Department', type: 'select', options: PHA.opts.list('departments') }, { name: 'is_active', label: 'Active', type: 'checkbox', value: t ? !!t.is_active : true }],
      submit: async (v) => { if (t) await PHA.put(`/api/titles/${t.id}`, v); else await PHA.post('/api/titles', v); PHA.toast('Title saved'); await PHA.reloadLookups(); done(); } });
  }
  function printRunForm(done) {
    PHA.formModal({ title: 'Record print run (new stock received)', intro: h('p', { class: 'small muted' }, 'Printing and production costs are added to Book Inventory and averaged into the unit cost. On credit, the printer becomes a supplier bill.'), fields: [
      { name: 'date', label: 'Date received', type: 'date', value: PHA.today(), required: true }, { name: 'title_id', label: 'Title', type: 'select', options: PHA.opts.titles, required: true },
      { name: 'quantity', label: 'Copies printed', type: 'number', min: 1, required: true }, { name: 'edition', label: 'Edition / reprint' },
      { name: 'printing_cost', label: 'Printing cost (GHS)', type: 'money', required: true }, { name: 'other_cost', label: 'Other production cost (design, paper, binding…)', type: 'money' },
      { name: 'supplier_id', label: 'Printer / supplier', type: 'select', options: () => PHA.opts.list('suppliers') }, { name: 'payment_method', label: 'Payment', type: 'select', options: PHA.opts.plain(['credit', 'bank_transfer', 'cheque', 'mobile_money', 'cash']), value: 'credit', required: true },
      { name: 'pay_account_id', label: 'Paid from', type: 'select', options: () => PHA.opts.registers(['bank', 'cash', 'mobile_money']), show: v => v.payment_method !== 'credit' }, { name: 'due_date', label: 'Bill due date', type: 'date', show: v => v.payment_method === 'credit' },
      { name: 'notes', label: 'Notes', full: true }],
      submit: async (v) => { const r = await PHA.post('/api/print-runs', { ...v, client_key: PHA.uid() }); PHA.toast(r.status === 'posted' ? 'Print run posted; stock and inventory value updated' : 'Print run submitted for approval'); await PHA.reloadLookups(); PHA.refreshBadge(); done(); } });
  }
  function adjustForm(done) {
    PHA.formModal({ title: 'Stock adjustment', fields: [
      { name: 'date', label: 'Date', type: 'date', value: PHA.today(), required: true }, { name: 'title_id', label: 'Title', type: 'select', options: PHA.opts.titles, required: true },
      { name: 'type', label: 'Type', type: 'select', required: true, options: [{ value: 'complimentary', label: 'Complimentary / review copies (expense)' }, { value: 'damaged', label: 'Damaged copies (write-off)' }, { value: 'return', label: 'Returned to stock' }, { value: 'opening', label: 'Opening stock' }, { value: 'adjustment', label: 'Stock count adjustment (+/−)' }] },
      { name: 'qty', label: 'Quantity', type: 'number', required: true, help: 'For count adjustments use a negative number for shortages' }, { name: 'unit_cost', label: 'Unit cost (GHS)', type: 'money', show: v => ['opening'].includes(v.type), help: 'Required for opening stock' },
      { name: 'reason', label: 'Reason', required: true, full: true }],
      submit: async (v) => { const r = await PHA.post('/api/stock-adjustments', { ...v, client_key: PHA.uid() }); PHA.toast(r.status === 'posted' ? 'Adjustment posted' : 'Adjustment submitted for approval'); await PHA.reloadLookups(); PHA.refreshBadge(); done(); } });
  }
  async function movements(t) {
    const d = await PHA.get(`/api/titles/${t.id}/movements`);
    PHA.modal({ title: `Stock card — ${t.title}`, size: 'wide', body: h('div', null, h('div', { class: 'kpis mb' }, PHA.kpi('On hand', PHA.num(d.title.qty_on_hand)), d.title.avg_cost !== null ? PHA.kpi('Average cost', money(d.title.avg_cost)) : null, d.title.stock_value !== null ? PHA.kpi('Stock value', money(d.title.stock_value)) : null, PHA.kpi('List price', money(d.title.list_price))),
      PHA.table([{ key: 'date', label: 'Date', type: 'date' }, { key: 'type', label: 'Movement', render: r => PHA.badge(r.type, r.qty > 0 ? 'green' : 'neutral') }, { key: 'ref', label: 'Ref' }, { key: 'notes', label: 'Notes' }, { key: 'qty', label: 'Qty in/(out)', type: 'number' }, { key: 'unit_cost', label: 'Unit cost', type: 'money' }, { key: 'total_cost', label: 'Value', type: 'money' }, { key: 'balance_qty', label: 'Balance qty', type: 'number' }, { key: 'balance_value', label: 'Balance value', type: 'money' }], d.movements, { exportModule: 'inventory', title: `Stock card ${t.title}`, sort: null, pageSize: 50 })) });
  }

  // ======================= ROYALTIES =======================
  PHA.pages.royalties = async (root, [tab = 'authors']) => {
    const go = (t) => { location.hash = `#/royalties/${t}`; };
    const terms = PHA.scope('royalty_agreements');
    const reload = () => PHA.pages.royalties(root, [tab]);
    root.replaceChildren(PHA.pageHead('Authors & Royalties', 'Author agreements, royalty accruals from actual sales, payments, advances and statements.',
      PHA.can('royalties', 'create') ? h('button', { class: 'btn', onclick: () => authorForm(null, reload) }, '+ Register author') : null,
      terms && PHA.can('royalties', 'create') ? h('button', { class: 'btn', onclick: () => agreementForm(null, reload) }, '+ Royalty agreement') : null,
      terms && PHA.can('royalties', 'approve') ? h('button', { class: 'btn green', onclick: () => accrueForm(reload) }, 'Calculate & accrue royalties') : null,
      terms && PHA.can('royalties', 'create') ? h('button', { class: 'btn green', onclick: () => payForm(reload) }, '+ Pay royalties / advance') : null),
      PHA.tabs([{ id: 'authors', label: 'Authors' }, { id: 'agreements', label: 'Agreements', show: terms }, { id: 'accruals', label: 'Accrual runs', show: terms }, { id: 'payments', label: 'Payments', show: terms }], tab, go), h('div', { id: 'tab' }));
    const body = root.querySelector('#tab');
    if (tab === 'authors') {
      const rows = await PHA.get('/api/authors');
      body.replaceChildren(PHA.card(null, PHA.table([{ key: 'name', label: 'Author', render: r => h('span', null, r.name, ' ', PHA.demoTag(r)) }, { key: 'titles', label: 'Titles', value: r => r.titles.map(t => t.title).join(', ') }, { key: 'phone', label: 'Phone' }, { key: 'email', label: 'Email' }, { key: 'payable', label: 'Royalties payable', type: 'money' },
        { key: 'act', label: '', sortable: false, noExport: true, render: r => h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, terms ? h('button', { class: 'btn small', onclick: () => statement(r) }, 'Royalty statement') : null, PHA.can('royalties', 'edit') ? h('button', { class: 'btn small', onclick: () => authorForm(r, reload) }, 'Edit') : null) }], rows, { exportModule: 'royalties', title: 'Authors' })));
    } else if (tab === 'agreements') {
      const rows = await PHA.get('/api/royalty-agreements');
      body.replaceChildren(PHA.card(null, PHA.table([{ key: 'author', label: 'Author' }, { key: 'title', label: 'Title' }, { key: 'basis', label: 'Basis', render: r => PHA.label(r.basis) }, { key: 'rate', label: 'Rate', value: r => r.basis === 'fixed_per_unit' ? `GHS ${r.fixed_amount}/copy` : `${r.rate}%` }, { key: 'start_date', label: 'From', type: 'date' }, { key: 'end_date', label: 'To', type: 'date' }, { key: 'advance', label: 'Advance paid', type: 'money' }, { key: 'advance_remaining', label: 'Unrecouped advance', type: 'money' }, { key: 'is_active', label: 'Status', render: r => PHA.badge(r.is_active ? 'active' : 'inactive') },
        { key: 'act', label: '', sortable: false, noExport: true, render: r => PHA.can('royalties', 'create') ? h('button', { class: 'btn small', onclick: () => agreementForm(r, reload) }, 'Edit') : '' }], rows, { exportModule: 'royalties', title: 'Royalty agreements' })));
    } else if (tab === 'accruals') {
      const runs = await PHA.get('/api/royalty-runs');
      body.replaceChildren(...(runs.length ? runs.map(r => PHA.card(h('div', { class: 'row grow' }, h('h3', null, `${r.ref} · ${PHA.date(r.period_start)} – ${PHA.date(r.period_end)}`), h('span', { class: 'spacer' }), h('strong', null, money(r.total)), PHA.jeLink(r)),
        PHA.table([{ key: 'author', label: 'Author' }, { key: 'title', label: 'Title' }, { key: 'units', label: 'Units sold', type: 'number' }, { key: 'royalty', label: 'Royalty earned', type: 'money' }, { key: 'advance_recouped', label: 'Advance recouped', type: 'money' }, { key: 'payable', label: 'Payable', type: 'money' }], r.accruals, { noTools: true, paginate: false }))).map(c => { c.classList.add('mb'); return c; }) : [h('div', { class: 'card empty' }, 'No royalty accruals yet.')]));
    } else {
      const rows = await PHA.get('/api/royalty-payments');
      body.replaceChildren(PHA.card(null, PHA.table([{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Ref' }, { key: 'author', label: 'Author' }, { key: 'kind', label: 'Type', render: r => PHA.badge(r.kind, 'blue') }, { key: 'gross', label: 'Gross', type: 'money' }, { key: 'wht', label: 'WHT', type: 'money' }, { key: 'net', label: 'Net paid', type: 'money' }, { key: 'status', label: 'Status', render: PHA.statusBadge, exportValue: r => r.status },
        { key: 'act', label: '', sortable: false, noExport: true, render: r => h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, PHA.jeLink(r), PHA.docActions('royalty_payment', r, 'royalties', reload)) }], rows, { exportModule: 'royalties', title: 'Royalty payments' })));
    }
  };
  function authorForm(a, done) {
    PHA.formModal({ title: a ? `Edit ${a.name}` : 'Register author', values: a || {}, fields: [{ name: 'name', label: 'Full name', required: true, full: true }, { name: 'phone', label: 'Phone' }, { name: 'email', label: 'Email', type: 'email' }, { name: 'tin', label: 'TIN / Ghana Card' }, { name: 'bank_details', label: 'Payment details (bank / MoMo)' }, { name: 'address', label: 'Address', type: 'textarea', full: true }, { name: 'is_active', label: 'Active', type: 'checkbox', value: a ? !!a.is_active : true }],
      submit: async (v) => { if (a) await PHA.put(`/api/authors/${a.id}`, v); else await PHA.post('/api/authors', v); PHA.toast('Author saved'); await PHA.reloadLookups(); done(); } });
  }
  function agreementForm(g, done) {
    PHA.formModal({ title: g ? 'Edit royalty agreement' : 'New royalty agreement', values: g || { basis: 'list_price', start_date: PHA.today() }, fields: [
      { name: 'author_id', label: 'Author', type: 'select', options: () => PHA.opts.list('authors'), required: true }, { name: 'title_id', label: 'Book title', type: 'select', options: () => PHA.opts.list('titles', 'title'), required: true },
      { name: 'basis', label: 'Royalty basis', type: 'select', required: true, options: [{ value: 'list_price', label: '% of list (cover) price × copies sold' }, { value: 'net_receipts', label: '% of net receipts (after discounts)' }, { value: 'fixed_per_unit', label: 'Fixed amount per copy sold' }] },
      { name: 'rate', label: 'Royalty rate (%)', type: 'number', step: '0.01', show: v => v.basis !== 'fixed_per_unit' }, { name: 'fixed_amount', label: 'Amount per copy (GHS)', type: 'money', show: v => v.basis === 'fixed_per_unit' },
      { name: 'start_date', label: 'Start date', type: 'date', required: true }, { name: 'end_date', label: 'End date (optional)', type: 'date' }, { name: 'terms', label: 'Other contractual terms', type: 'textarea', full: true }, { name: 'is_active', label: 'Active', type: 'checkbox', value: g ? !!g.is_active : true }],
      submit: async (v) => { await PHA.post('/api/royalty-agreements', { ...v, id: g && g.id }); PHA.toast('Agreement saved'); done(); } });
  }
  function accrueForm(done) {
    const today = PHA.today(); const qm = Math.floor((+today.slice(5, 7) - 1) / 3) * 3; const qStart = new Date(Date.UTC(+today.slice(0, 4), qm - 3, 1)).toISOString().slice(0, 10); const qEnd = PHA.addDays(`${today.slice(0, 4)}-${String(qm + 1).padStart(2, '0')}-01`, -1);
    const preview = h('div');
    const f = PHA.form([{ name: 'from', label: 'Sales from', type: 'date', value: qStart, required: true }, { name: 'to', label: 'Sales to', type: 'date', value: qEnd, required: true }, { name: 'date', label: 'Posting date', type: 'date', value: qEnd, required: true }]);
    const show = async () => { try { const v = f.validate(); const rows = await PHA.get('/api/royalties/preview' + PHA.qs(v)); preview.replaceChildren(rows.length ? PHA.table([{ key: 'author', label: 'Author' }, { key: 'title', label: 'Title' }, { key: 'basis', label: 'Basis', render: r => PHA.label(r.basis) }, { key: 'units', label: 'Units', type: 'number' }, { key: 'royalty', label: 'Royalty', type: 'money' }, { key: 'advance_recouped', label: 'Advance recouped', type: 'money' }, { key: 'payable', label: 'Payable', type: 'money' }], rows, { noTools: true, paginate: false, footer: l => ({ author: 'Total', royalty: l.reduce((s, r) => s + r.royalty, 0), payable: l.reduce((s, r) => s + r.payable, 0) }) }) : h('p', { class: 'muted' }, 'No unaccrued sales for these dates.')); } catch (e) { PHA.toast(e.message, 'error'); } };
    PHA.modal({ title: 'Calculate & accrue royalties', size: 'wide', body: h('div', null, h('p', { class: 'small muted' }, 'Royalties are calculated from posted sales of each title under its active agreement. Posting debits Author Royalties (cost of sales), recoups any advance and credits Author Royalties Payable. Sales already accrued are never counted twice.'), f.el, h('div', { class: 'mt' }, h('button', { class: 'btn', onclick: show }, 'Preview calculation')), h('div', { class: 'mt' }, preview)),
      actions: [{ label: 'Cancel' }, { label: 'Post accrual', class: 'green', onClick: async () => { const r = await PHA.post('/api/royalties/accrue', f.validate()); PHA.toast(`Royalties of ${money(r.total)} accrued (${r.journal})`); done(); } }] });
    show();
  }
  async function payForm(done) {
    const ags = await PHA.get('/api/royalty-agreements');
    const authors = await PHA.get('/api/authors');
    PHA.formModal({ title: 'Pay royalties or advance', fields: [
      { name: 'date', label: 'Payment date', type: 'date', value: PHA.today(), required: true }, { name: 'author_id', label: 'Author', type: 'select', options: authors.map(a => ({ value: a.id, label: `${a.name} — payable ${money(a.payable)}` })), required: true },
      { name: 'kind', label: 'Type', type: 'select', options: [{ value: 'payment', label: 'Royalty payment (settles payable)' }, { value: 'advance', label: 'Advance against future royalties' }], value: 'payment', required: true },
      { name: 'agreement_id', label: 'Agreement', type: 'select', options: ags.map(g => ({ value: g.id, label: `${g.author} – ${g.title}` })), show: v => v.kind === 'advance' },
      { name: 'gross', label: 'Gross amount (GHS)', type: 'money', required: true }, { name: 'wht_code', label: 'Withholding tax', type: 'select', options: PHA.opts.tax('withholding'), placeholder: 'None', value: 'WHT-ROY' },
      { name: 'pay_account_id', label: 'Paid from', type: 'select', options: () => PHA.opts.registers(['bank', 'mobile_money', 'cash']), required: true }, { name: 'notes', label: 'Notes', full: true }],
      submit: async (v) => { const r = await PHA.post('/api/royalty-payments', { ...v, client_key: PHA.uid() }); PHA.toast(r.status === 'posted' ? 'Payment posted' : 'Payment submitted for approval'); PHA.refreshBadge(); done(); } });
  }
  async function statement(a) {
    const s = await PHA.get(`/api/authors/${a.id}/statement`);
    PHA.modal({ title: `Royalty statement — ${a.name}`, size: 'wide', body: h('div', null, h('div', { class: 'print-only' }, h('h2', null, s.company), h('p', null, `Royalty statement for ${a.name} to ${PHA.date(s.to)}`)),
      h('div', { class: 'kpis mb' }, PHA.kpi('Royalties earned', money(s.accruals.reduce((x, r) => x + r.royalty, 0))), PHA.kpi('Paid (gross)', money(s.payments.filter(p => p.kind === 'payment').reduce((x, r) => x + r.gross, 0))), PHA.kpi('Balance payable', money(s.closing_payable), { tone: 'amber' })),
      h('h3', null, 'Agreements'), PHA.table([{ key: 'title', label: 'Title' }, { key: 'basis', label: 'Basis', render: r => PHA.label(r.basis) }, { key: 'rate', label: 'Rate', value: r => r.basis === 'fixed_per_unit' ? `GHS ${r.fixed_amount}/copy` : `${r.rate}%` }, { key: 'advance', label: 'Advance', type: 'money' }, { key: 'advance_recouped', label: 'Recouped', type: 'money' }], s.agreements, { noTools: true, paginate: false }),
      h('h3', { class: 'mt' }, 'Royalties earned'), PHA.table([{ key: 'date', label: 'Posted', type: 'date' }, { key: 'ref', label: 'Run' }, { key: 'title', label: 'Title' }, { key: 'period', label: 'Sales period', value: r => `${PHA.date(r.period_start)} – ${PHA.date(r.period_end)}` }, { key: 'units', label: 'Units', type: 'number' }, { key: 'royalty', label: 'Royalty', type: 'money' }, { key: 'advance_recouped', label: 'Advance recouped', type: 'money' }, { key: 'payable', label: 'Payable', type: 'money' }], s.accruals, { search: false, exportModule: 'royalties', title: `Royalty statement ${a.name}` }),
      h('h3', { class: 'mt' }, 'Payments'), PHA.table([{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Ref' }, { key: 'kind', label: 'Type' }, { key: 'gross', label: 'Gross', type: 'money' }, { key: 'wht', label: 'WHT', type: 'money' }, { key: 'net', label: 'Net', type: 'money' }], s.payments, { noTools: true, paginate: false })),
      actions: [{ label: 'Close' }, { label: 'Print', class: 'primary', close: false, onClick: () => { window.print(); return false; } }] });
  }
})();
