'use strict';
// Chart of accounts, journal & ledger, budgets & projections, financial reports centre.
(() => {
  const { h, money } = PHA;
  const L = () => PHA.state.lookups;
  const TYPES = [['asset', 'Assets'], ['liability', 'Liabilities'], ['equity', 'Equity'], ['revenue', 'Revenue'], ['cost_of_sales', 'Cost of Sales'], ['expense', 'Operating Expenses'], ['other_income', 'Other Income'], ['other_expense', 'Other Expenses']];

  // ======================= CHART OF ACCOUNTS =======================
  PHA.pages.accounts = async (root) => {
    const rows = await PHA.get('/api/accounts');
    const reload = () => PHA.pages.accounts(root);
    const byType = TYPES.map(([t, label]) => ({ t, label, rows: rows.filter(r => r.type === t) }));
    const depth = (r) => { let d = 0, p = r; while (p && p.parent_id) { d++; p = rows.find(x => x.id === p.parent_id); } return d; };
    root.replaceChildren(PHA.pageHead('Chart of Accounts', 'Double-entry account structure. Balances are computed from posted journal entries and cannot be edited directly.',
      PHA.can('accounts', 'create') ? h('button', { class: 'btn green', onclick: () => accountForm(null, rows, reload) }, '+ New account') : null),
      ...byType.map(g => h('div', { class: 'card mb' }, h('div', { class: 'card-head' }, h('h2', null, g.label), h('span', { class: 'spacer' }), h('span', { class: 'small muted' }, `${g.rows.filter(r => !r.is_header).length} accounts`)),
        PHA.table([{ key: 'code', label: 'Code', render: r => h('span', { style: { paddingLeft: depth(r) * 14 + 'px', fontWeight: r.is_header ? 700 : 400 } }, r.code) }, { key: 'name', label: 'Account name', render: r => h('span', { style: { fontWeight: r.is_header ? 700 : 400 } }, r.name, r.system_key ? h('span', { class: 'badge blue', style: { marginLeft: '6px' }, title: 'Used by automatic postings' }, 'system') : null, r.sensitivity ? h('span', { class: 'badge amber', style: { marginLeft: '6px' } }, `restricted: ${r.sensitivity}`) : null) },
          { key: 'normal_balance', label: 'Normal', render: r => PHA.label(r.normal_balance) }, { key: 'cf_category', label: 'Cash flow', render: r => PHA.label(r.cf_category) }, { key: 'balance', label: 'Balance (GHS)', type: 'money', render: r => r.balance === null ? h('span', { class: 'muted small' }, 'Restricted') : h('span', { style: { fontWeight: r.is_header ? 700 : 400 } }, money(r.balance, { symbol: false })) },
          { key: 'is_active', label: 'Status', render: r => PHA.badge(r.is_active ? 'active' : 'inactive') },
          { key: 'act', label: '', sortable: false, noExport: true, render: r => h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, !r.is_header && PHA.can('journal', 'view') && r.balance !== null ? h('a', { class: 'btn small', href: `#/journal/ledger/${r.id}` }, 'Ledger') : null, PHA.can('accounts', 'edit') ? h('button', { class: 'btn small', onclick: () => accountForm(r, rows, reload) }, 'Edit') : null) }],
        g.rows, { exportModule: 'accounts', title: `Chart of accounts – ${g.label}`, paginate: false, sort: 'code', search: false }))));
  };
  function accountForm(a, rows, done) {
    PHA.formModal({ title: a ? `Edit ${a.code} ${a.name}` : 'New account', values: a ? { ...a, is_active: !!a.is_active } : { is_active: true }, fields: [
      { name: 'code', label: 'Account code', required: true, help: 'Digits only, e.g. 6450' }, { name: 'name', label: 'Account name', required: true },
      { name: 'type', label: 'Category', type: 'select', options: TYPES.map(([value, label]) => ({ value, label })), required: true },
      { name: 'parent_id', label: 'Group (parent)', type: 'select', options: rows.filter(r => r.is_header).map(r => ({ value: r.id, label: `${r.code} ${r.name}` })) },
      { name: 'cf_category', label: 'Cash flow classification', type: 'select', options: PHA.opts.plain(['operating', 'investing', 'financing', 'cash', 'none']) },
      { name: 'sensitivity', label: 'Confidentiality', type: 'select', options: [{ value: 'payroll', label: 'Payroll (restricted)' }, { value: 'bank', label: 'Bank balance (restricted)' }, { value: 'cash', label: 'Cash balance (restricted)' }], placeholder: 'Normal' },
      { name: 'description', label: 'Description', type: 'textarea', full: true }, !a ? { name: 'is_header', label: 'This is a group heading (no postings)', type: 'checkbox' } : { name: 'is_active', label: 'Active', type: 'checkbox' }],
      submit: async (v) => { if (a) await PHA.put(`/api/accounts/${a.id}`, v); else await PHA.post('/api/accounts', v); PHA.toast('Account saved'); await PHA.reloadLookups(); done(); } });
  }

  // ======================= JOURNAL & LEDGER =======================
  PHA.pages.journal = async (root, [tab = 'entries', id]) => {
    const go = (t) => { location.hash = `#/journal/${t}`; };
    root.replaceChildren(PHA.pageHead('Journal & General Ledger', 'Every posted transaction with its debit and credit lines. Corrections are made by reversal, never by editing or deleting.',
      PHA.can('journal', 'create') ? h('button', { class: 'btn green', onclick: () => journalForm('standard', () => PHA.pages.journal(root, ['manual'])) }, '+ Journal entry') : null,
      PHA.can('journal', 'create') ? h('button', { class: 'btn', onclick: () => journalForm('opening', () => PHA.pages.journal(root, ['manual'])) }, '+ Opening balances') : null),
      PHA.tabs([{ id: 'entries', label: 'All journal entries' }, { id: 'manual', label: 'Manual journals' }, { id: 'ledger', label: 'Account ledger' }], tab, go), h('div', { id: 'tab' }));
    const body = root.querySelector('#tab');
    if (tab === 'entries') {
      const state = { from: PHA.addDays(PHA.today(), -30), to: PHA.today(), search: '' };
      const s = h('input', { type: 'search', placeholder: 'Ref or description' });
      const f = h('input', { type: 'date', value: state.from }), t = h('input', { type: 'date', value: state.to });
      const area = h('div');
      const load = async () => { state.from = f.value; state.to = t.value; state.search = s.value; area.replaceChildren(PHA.loading()); const rows = await PHA.get('/api/journal-entries' + PHA.qs(state));
        area.replaceChildren(PHA.table([{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Ref', render: r => h('a', { href: '#', onclick: (e) => { e.preventDefault(); PHA.showJournal(r.id); } }, r.ref) }, { key: 'description', label: 'Description' }, { key: 'source_type', label: 'Source', render: r => PHA.label(r.source_type) }, { key: 'entry_type', label: 'Type', render: r => h('span', null, PHA.badge(r.entry_type, r.entry_type === 'reversal' ? 'red' : 'blue'), r.reversed_by ? [' ', PHA.badge('reversed')] : null, ' ', PHA.demoTag(r)) }, { key: 'total', label: 'Amount', type: 'money' }, { key: 'created_by_name', label: 'Posted by' }, { key: 'approved_by_name', label: 'Approved by' }],
          rows, { exportModule: 'journal', title: 'Journal entries', subtitle: `${state.from} to ${state.to}`, onRow: r => PHA.showJournal(r.id) })); };
      body.replaceChildren(PHA.card(null, h('div', { class: 'filters' }, h('div', { class: 'field' }, h('label', null, 'From'), f), h('div', { class: 'field' }, h('label', null, 'To'), t), h('div', { class: 'field' }, h('label', null, 'Search'), s), h('button', { class: 'btn primary', onclick: load }, 'Apply')), area));
      await load();
    } else if (tab === 'manual') {
      const rows = await PHA.get('/api/journals/manual');
      const reload = () => PHA.pages.journal(root, ['manual']);
      body.replaceChildren(PHA.card(null, PHA.table([{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Ref' }, { key: 'description', label: 'Description' }, { key: 'entry_type', label: 'Type', render: r => PHA.badge(r.entry_type, 'blue') }, { key: 'lines', label: 'Lines', value: r => r.lines.length }, { key: 'total', label: 'Amount', type: 'money' }, { key: 'created_by_name', label: 'Prepared by' }, { key: 'status', label: 'Status', render: PHA.statusBadge, exportValue: r => r.status },
        { key: 'act', label: '', sortable: false, noExport: true, render: r => h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, PHA.jeLink(r), PHA.docActions('journal', r, 'journal', reload)) }], rows, { exportModule: 'journal', title: 'Manual journals' })));
    } else {
      const sel = h('select', null, PHA.opts.accounts().map(o => h('option', { value: o.value, selected: String(o.value) === String(id) }, o.label)));
      const f = h('input', { type: 'date', value: PHA.yearStart() }), t = h('input', { type: 'date', value: PHA.today() });
      const area = h('div');
      const load = async () => { area.replaceChildren(PHA.loading()); try { const d = await PHA.get(`/api/ledger/${sel.value}` + PHA.qs({ from: f.value, to: t.value }));
        area.replaceChildren(h('div', { class: 'kpis mb' }, PHA.kpi('Opening balance', money(d.opening)), PHA.kpi('Closing balance', money(d.closing), { tone: 'green' }), PHA.kpi('Normal balance', PHA.label(d.account.normal_balance))),
          PHA.table([{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Ref', render: r => h('a', { href: '#', onclick: (e) => { e.preventDefault(); PHA.showJournal(r.entry_id); } }, r.ref) }, { key: 'description', label: 'Description' }, { key: 'memo', label: 'Memo' }, { key: 'debit', label: 'Debit', type: 'money' }, { key: 'credit', label: 'Credit', type: 'money' }, { key: 'balance', label: 'Balance', type: 'money' }, { key: 'cleared_recon_id', label: 'Cleared', render: r => r.cleared_recon_id ? '✓' : '' }],
            d.rows, { exportModule: 'journal', title: `Ledger ${d.account.code} ${d.account.name}`, subtitle: `${f.value} to ${t.value}`, pageSize: 100, footer: l => ({ description: 'Totals', debit: l.reduce((s, r) => s + r.debit, 0), credit: l.reduce((s, r) => s + r.credit, 0) }) })); } catch (e) { area.replaceChildren(PHA.errorBox(e)); } };
      body.replaceChildren(PHA.card(null, h('div', { class: 'filters' }, h('div', { class: 'field', style: { minWidth: '320px' } }, h('label', null, 'Account'), sel), h('div', { class: 'field' }, h('label', null, 'From'), f), h('div', { class: 'field' }, h('label', null, 'To'), t), h('button', { class: 'btn primary', onclick: load }, 'Show')), area));
      await load();
    }
  };
  function journalForm(type, done) {
    const isOpen = type === 'opening';
    const lines = []; const tbody = h('tbody'); const tot = h('div', { class: 'totals-box' });
    const f = PHA.form([{ name: 'date', label: 'Date', type: 'date', value: PHA.today(), required: true }, { name: 'entry_type', label: 'Entry type', type: 'select', placeholder: false, value: type, options: isOpen ? [{ value: 'opening', label: 'Opening balances' }] : [{ value: 'standard', label: 'Standard journal' }, { value: 'adjustment', label: 'Adjustment (accruals, depreciation, corrections)' }] },
      { name: 'description', label: 'Narration / description', required: true, full: true }, isOpen ? { name: 'auto_balance', label: 'Post any difference to Opening Balance Equity', type: 'checkbox', value: true, full: true } : null].filter(Boolean));
    const accOpts = PHA.opts.accounts();
    const add = () => {
      const a = h('select', null, h('option', { value: '' }, '— Account —'), accOpts.map(o => h('option', { value: o.value }, o.label)));
      const dr = h('input', { type: 'number', step: '0.01', style: { width: '120px' } }), cr = h('input', { type: 'number', step: '0.01', style: { width: '120px' } }), memo = h('input', { placeholder: 'Memo' });
      const dep = h('select', null, h('option', { value: '' }, '—'), L().departments.map(d => h('option', { value: d.id }, d.name)));
      [dr, cr].forEach(i => i.addEventListener('input', () => { if (i === dr && dr.value) cr.value = ''; if (i === cr && cr.value) dr.value = ''; calc(); }));
      const l = { a, dr, cr, memo, dep }; const tr = h('tr', null, h('td', null, a), h('td', null, memo), h('td', null, dep), h('td', null, dr), h('td', null, cr), h('td', null, h('button', { class: 'btn small danger', type: 'button', onclick: () => { lines.splice(lines.indexOf(l), 1); tr.remove(); calc(); } }, '✕')));
      lines.push(l); tbody.append(tr);
    };
    const calc = () => { const d = lines.reduce((s, l) => s + (+l.dr.value || 0), 0), c = lines.reduce((s, l) => s + (+l.cr.value || 0), 0); const diff = Math.round((d - c) * 100) / 100;
      tot.replaceChildren(h('div', null, h('span', null, 'Total debits'), h('span', null, money(d))), h('div', null, h('span', null, 'Total credits'), h('span', null, money(c))), h('div', { class: 'grand' }, h('span', null, 'Difference'), h('span', { class: diff === 0 ? 'pos' : 'neg' }, diff === 0 ? 'Balanced ✓' : money(diff)))); };
    add(); add(); calc();
    PHA.modal({ title: isOpen ? 'Opening balances' : 'Journal entry', size: 'wide', body: h('div', null, h('p', { class: 'notice mb' }, isOpen ? 'Enter balances brought forward from the previous system: debit balances for assets, credit balances for liabilities and equity.' : 'Debits must equal credits. Manual journals go through approval before they reach the ledger.'), f.el,
      h('div', { class: 'table-wrap mt' }, h('table', { class: 'lines-table' }, h('thead', null, h('tr', null, ['Account', 'Memo', 'Department', 'Debit', 'Credit', ''].map(x => h('th', null, x)))), tbody)),
      h('div', { class: 'row mt' }, h('button', { class: 'btn small', type: 'button', onclick: add }, '+ Add line'), tot)),
      actions: [{ label: 'Cancel' }, { label: 'Submit journal', class: 'green', onClick: async () => { const v = f.validate(); const r = await PHA.post('/api/journals', { ...v, client_key: PHA.uid(), lines: lines.filter(l => l.a.value).map(l => ({ account_id: l.a.value, debit: l.dr.value, credit: l.cr.value, memo: l.memo.value, department_id: l.dep.value || null })) }); PHA.toast(r.status === 'posted' ? 'Journal posted' : 'Journal submitted for approval'); PHA.refreshBadge(); done(); } }] });
  }

  // ======================= BUDGETS & PROJECTIONS =======================
  PHA.pages.budgets = async (root, [tab = 'budgets', id]) => {
    const go = (t) => { location.hash = `#/budgets/${t}`; };
    root.replaceChildren(PHA.pageHead('Budgets & Projections', 'Monthly, quarterly and annual budgets, forecasts and scenario planning, compared against actual results.',
      PHA.can('budgets', 'create') ? h('button', { class: 'btn green', onclick: () => budgetForm(() => PHA.pages.budgets(root, ['budgets'])) }, '+ New budget / forecast') : null),
      PHA.tabs([{ id: 'budgets', label: 'Budgets & forecasts' }, { id: 'projections', label: 'Scenario projections', show: PHA.scope('projections') }, { id: 'edit', label: 'Budget editor', show: !!id }], tab, go), h('div', { id: 'tab' }));
    const body = root.querySelector('#tab');
    if (tab === 'edit' && id) return budgetEditor(body, id);
    if (tab === 'projections') return projections(body);
    const rows = await PHA.get('/api/budgets');
    const reload = () => PHA.pages.budgets(root, ['budgets']);
    body.replaceChildren(PHA.card(null, PHA.table([{ key: 'name', label: 'Name', render: r => h('a', { href: `#/budgets/edit/${r.id}` }, r.name, ' ', PHA.demoTag(r)) }, { key: 'kind', label: 'Type', type: 'badge' }, { key: 'scenario', label: 'Scenario', render: r => PHA.badge(r.scenario, r.scenario === 'optimistic' ? 'green' : r.scenario === 'conservative' ? 'amber' : 'blue') }, { key: 'fy_name', label: 'Year' }, { key: 'total_revenue', label: 'Income', type: 'money' }, { key: 'total_costs', label: 'Costs', type: 'money' }, { key: 'net', label: 'Planned profit', type: 'money', value: r => r.total_revenue - r.total_costs }, { key: 'status', label: 'Status', type: 'badge' },
      { key: 'act', label: '', sortable: false, noExport: true, render: r => h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, h('a', { class: 'btn small', href: `#/budgets/edit/${r.id}` }, 'Open'), PHA.can('reports', 'view') ? h('a', { class: 'btn small', href: `#/reports/bva?budget_id=${r.id}` }, 'vs Actual') : null,
        PHA.can('budgets', 'approve') && r.status !== 'approved' ? h('button', { class: 'btn small green', onclick: async () => { await PHA.post(`/api/budgets/${r.id}/status`, { status: 'approved' }); PHA.toast('Budget approved'); reload(); } }, 'Approve') : null,
        PHA.can('budgets', 'approve') && r.status === 'approved' ? h('button', { class: 'btn small', onclick: async () => { await PHA.post(`/api/budgets/${r.id}/status`, { status: 'archived' }); reload(); } }, 'Archive') : null,
        PHA.can('budgets', 'delete') && r.status === 'draft' ? h('button', { class: 'btn small danger', onclick: async () => { if (await PHA.confirm('Delete budget', `Delete draft "${r.name}"?`, { danger: true, okLabel: 'Delete' })) { await PHA.del(`/api/budgets/${r.id}`); reload(); } } }, 'Delete') : null) }],
    rows, { exportModule: 'budgets', title: 'Budgets', empty: 'No budgets yet. Create one from last year\'s actual figures in a single step.' })));
  };
  async function budgetForm(done) {
    const budgets = await PHA.get('/api/budgets');
    PHA.formModal({ title: 'New budget or forecast', fields: [
      { name: 'name', label: 'Name', required: true, full: true, placeholder: 'e.g. Operating Budget FY2027' }, { name: 'fiscal_year_id', label: 'Financial year', type: 'select', options: L().fiscal_years.map(f => ({ value: f.id, label: f.name })), required: true },
      { name: 'kind', label: 'Type', type: 'select', options: [{ value: 'budget', label: 'Budget' }, { value: 'forecast', label: 'Forecast / projection' }], value: 'budget', required: true },
      { name: 'scenario', label: 'Scenario', type: 'select', options: PHA.opts.plain(['realistic', 'optimistic', 'conservative']), value: 'realistic', required: true },
      { name: 'seed', label: 'Start from', type: 'select', placeholder: false, options: [{ value: 'actuals', label: "Last year's actual results" }, { value: 'copy', label: 'Copy another budget' }, { value: 'blank', label: 'Blank' }], value: 'actuals' },
      { name: 'copy_from', label: 'Budget to copy', type: 'select', options: budgets.map(b => ({ value: b.id, label: b.name })), show: v => v.seed === 'copy' },
      { name: 'revenue_growth', label: 'Revenue growth %', type: 'number', step: '0.1', value: 10, show: v => v.seed !== 'blank' }, { name: 'cost_growth', label: 'Cost growth %', type: 'number', step: '0.1', value: 5, show: v => v.seed !== 'blank' },
      { name: 'notes', label: 'Assumptions / notes', type: 'textarea', full: true }],
      submit: async (v) => { const r = await PHA.post('/api/budgets', v); PHA.toast('Budget created'); location.hash = `#/budgets/edit/${r.id}`; } });
  }
  async function budgetEditor(body, id) {
    const b = await PHA.get(`/api/budgets/${id}`);
    const editable = PHA.can('budgets', 'edit') && (b.status !== 'approved' || PHA.state.me.user.permissions.isSuper);
    const rows = b.rows.map(r => ({ ...r })); const tbody = h('tbody'); const tfoot = h('tfoot');
    const accOpts = PHA.opts.accounts(a => ['revenue', 'cost_of_sales', 'expense', 'other_income', 'other_expense'].includes(a.type));
    const credit = (t) => ['revenue', 'other_income'].includes(t);
    const draw = () => {
      tbody.replaceChildren(...rows.map((r, idx) => h('tr', null, h('td', { class: 'nowrap' }, `${r.code} ${r.name}`, r.title ? h('div', { class: 'small muted' }, r.title) : null),
        b.months.map(m => h('td', null, editable ? h('input', { type: 'number', step: '0.01', value: r.months[m] || '', oninput: (e) => { r.months[m] = +e.target.value || 0; totals(); } }) : h('span', { class: 'num' }, money(r.months[m], { symbol: false })))),
        h('td', { class: 'num', 'data-row': idx }, money(Object.values(r.months).reduce((s, x) => s + (+x || 0), 0), { symbol: false })),
        editable ? h('td', null, h('button', { class: 'btn small danger', onclick: () => { rows.splice(idx, 1); draw(); } }, '✕')) : null)));
      totals();
    };
    const totals = () => {
      tbody.querySelectorAll('td[data-row]').forEach(td => { const r = rows[+td.dataset.row]; td.textContent = money(Object.values(r.months).reduce((s, x) => s + (+x || 0), 0), { symbol: false }); });
      const sum = (pred, m) => rows.filter(pred).reduce((s, r) => s + (+r.months[m] || 0), 0);
      const inc = b.months.map(m => sum(r => credit(r.type), m)), cost = b.months.map(m => sum(r => !credit(r.type), m));
      tfoot.replaceChildren(h('tr', { class: 'r-total' }, h('td', null, 'Total income'), inc.map(v => h('td', { class: 'num' }, money(v, { symbol: false }))), h('td', { class: 'num' }, money(inc.reduce((a, c) => a + c, 0), { symbol: false }))),
        h('tr', { class: 'r-total' }, h('td', null, 'Total costs'), cost.map(v => h('td', { class: 'num' }, money(v, { symbol: false }))), h('td', { class: 'num' }, money(cost.reduce((a, c) => a + c, 0), { symbol: false }))),
        h('tr', { class: 'r-grand' }, h('td', null, 'Planned profit'), inc.map((v, i) => h('td', { class: 'num' }, money(v - cost[i], { symbol: false }))), h('td', { class: 'num' }, money(inc.reduce((a, c) => a + c, 0) - cost.reduce((a, c) => a + c, 0), { symbol: false }))));
    };
    const addSel = h('select', null, h('option', { value: '' }, '— Add account line —'), accOpts.map(o => h('option', { value: o.value }, o.label)));
    const titleSel = h('select', null, h('option', { value: '' }, '(all titles)'), L().titles.map(t => h('option', { value: t.id }, t.title)));
    const quarterly = h('div');
    const q = () => { const qs = [0, 1, 2, 3].map(i => b.months.slice(i * 3, i * 3 + 3)); quarterly.replaceChildren(PHA.table([{ key: 'name', label: 'Account' }, ...qs.map((_, i) => ({ key: 'q' + i, label: `Q${i + 1}`, type: 'money' })), { key: 'year', label: 'Annual', type: 'money' }],
      rows.map(r => ({ name: `${r.code} ${r.name}${r.title ? ' – ' + r.title : ''}`, ...Object.fromEntries(qs.map((ms, i) => ['q' + i, ms.reduce((s, m) => s + (+r.months[m] || 0), 0)])), year: Object.values(r.months).reduce((s, x) => s + (+x || 0), 0) })), { exportModule: 'budgets', title: `${b.name} – quarterly`, paginate: false })); };
    body.replaceChildren(h('div', { class: 'card mb' }, h('div', { class: 'row' }, h('div', { class: 'grow' }, h('h2', null, b.name), h('div', { class: 'small muted' }, `${b.fy_name} · ${PHA.label(b.kind)} · ${PHA.label(b.scenario)} scenario`, b.notes ? ` · ${b.notes}` : '')), PHA.badge(b.status),
      PHA.can('reports', 'view') ? h('a', { class: 'btn', href: `#/reports/bva?budget_id=${b.id}` }, 'Compare with actual') : null,
      editable ? h('button', { class: 'btn green', onclick: async () => { try { await PHA.put(`/api/budgets/${b.id}/lines`, { rows: rows.map(r => ({ account_id: r.account_id, title_id: r.title_id, months: r.months })) }); PHA.toast('Budget saved'); } catch (e) { PHA.toast(e.message, 'error'); } } }, 'Save budget') : null),
      !editable && b.status === 'approved' ? h('p', { class: 'notice mt' }, 'This budget is approved and locked. Create a copy to make revisions.') : null),
      h('div', { class: 'card mb' }, h('h3', null, 'Monthly budget (GHS)'), editable ? h('div', { class: 'row mb' }, addSel, titleSel, h('button', { class: 'btn', onclick: () => { const a = L().accounts.find(x => String(x.id) === addSel.value); if (!a) return; const t = L().titles.find(x => String(x.id) === titleSel.value); rows.push({ account_id: a.id, code: a.code, name: a.name, type: a.type, title_id: t ? t.id : null, title: t ? t.title : null, months: Object.fromEntries(b.months.map(m => [m, 0])) }); draw(); } }, 'Add line'), h('span', { class: 'small muted' }, 'Add a title for book-by-book revenue or printing-cost projections.')) : null,
        h('div', { class: 'table-wrap' }, h('table', { class: 'budget-grid' }, h('thead', null, h('tr', null, h('th', null, 'Account'), b.months.map(m => h('th', { class: 'num' }, new Date(m + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'short', year: '2-digit' }))), h('th', { class: 'num' }, 'Year'), editable ? h('th') : null)), tbody, tfoot))),
      h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h3', null, 'Quarterly & annual view'), h('span', { class: 'spacer' }), h('button', { class: 'btn small', onclick: q }, 'Refresh')), quarterly));
    draw(); q();
  }
  async function projections(body) {
    const budgets = (await PHA.get('/api/budgets'));
    const f = PHA.form([
      { name: 'base', label: 'Baseline', type: 'select', placeholder: false, options: [{ value: 'actual', label: 'Trailing 12 months of actual results' }, ...budgets.map(b => ({ value: `budget:${b.id}`, label: `Budget: ${b.name}` }))] },
      { name: 'months', label: 'Months to project', type: 'number', value: 12, min: 3 },
      { type: 'heading', label: 'Optimistic' }, { name: 'opt_rev', label: 'Revenue growth %', type: 'number', value: 15 }, { name: 'opt_cost', label: 'Cost growth %', type: 'number', value: 5 }, { name: 'opt_collect', label: 'Monthly cash collection %', type: 'number', value: 95, full: true },
      { type: 'heading', label: 'Realistic' }, { name: 'real_rev', label: 'Revenue growth %', type: 'number', value: 5 }, { name: 'real_cost', label: 'Cost growth %', type: 'number', value: 5 }, { name: 'real_collect', label: 'Monthly cash collection %', type: 'number', value: 85, full: true },
      { type: 'heading', label: 'Conservative' }, { name: 'cons_rev', label: 'Revenue growth %', type: 'number', value: -10 }, { name: 'cons_cost', label: 'Cost growth %', type: 'number', value: 8 }, { name: 'cons_collect', label: 'Monthly cash collection %', type: 'number', value: 70, full: true }]);
    const out = h('div');
    const run = async () => {
      out.replaceChildren(PHA.loading());
      const v = f.values(); if (v.base === 'actual') delete v.base;
      const d = await PHA.get('/api/projections' + PHA.qs(v));
      const sc = d.scenarios; const names = ['optimistic', 'realistic', 'conservative']; const colors = ['#2E9E6B', '#1B2A4A', '#C98A1B'];
      out.replaceChildren(
        h('div', { class: 'grid g3 mb' }, names.map((n, i) => h('div', { class: 'card', style: { borderTop: `3px solid ${colors[i]}` } }, h('h3', null, PHA.label(n)), h('div', { class: 'kv' }, h('div', null, 'Revenue'), h('div', null, money(sc[n].totals.revenue)), h('div', null, 'Net profit'), h('div', null, h('strong', null, money(sc[n].totals.net_profit))), h('div', null, 'Closing cash'), h('div', null, money(sc[n].totals.closing_cash)), h('div', null, 'Lowest cash point'), h('div', { class: sc[n].totals.lowest_cash < 0 ? 'neg' : '' }, money(sc[n].totals.lowest_cash)))))),
        h('div', { class: 'grid g2 mb' }, PHA.card('Projected net profit by month', PHA.charts.line(d.months, names.map((n, i) => ({ name: PHA.label(n), values: sc[n].rows.map(r => r.net_profit), color: colors[i] })), { area: false })),
          PHA.card('Projected closing cash (cash-flow projection)', PHA.charts.line(d.months, names.map((n, i) => ({ name: PHA.label(n), values: sc[n].rows.map(r => r.closing_cash), color: colors[i] })), { area: false }))),
        PHA.card(`Realistic scenario detail · baseline: ${d.base} · opening cash ${money(d.opening_cash)}`, PHA.table([{ key: 'month', label: 'Month' }, { key: 'revenue', label: 'Revenue', type: 'money' }, { key: 'cost_of_sales', label: 'Cost of sales', type: 'money' }, { key: 'expenses', label: 'Expenses', type: 'money' }, { key: 'net_profit', label: 'Net profit', type: 'money' }, { key: 'cash_in', label: 'Cash in', type: 'money' }, { key: 'cash_out', label: 'Cash out', type: 'money' }, { key: 'closing_cash', label: 'Closing cash', type: 'money' }], sc.realistic.rows, { exportModule: 'budgets', title: 'Projection – realistic', paginate: false, search: false })),
        h('div', { class: 'grid g2 mt' }, PHA.card('Book-by-book revenue projection', PHA.table([{ key: 'title', label: 'Title' }, { key: 'trailing_revenue', label: 'Last 12 months', type: 'money' }, ...names.map(n => ({ key: n, label: PHA.label(n), type: 'money' }))], d.titles, { exportModule: 'budgets', title: 'Title revenue projection', paginate: false, search: false })),
          PHA.card('Printing & production cost projection', h('div', { class: 'kv' }, h('div', null, 'Last 12 months'), h('div', null, `${money(d.production.trailing_cost)} for ${PHA.num(d.production.trailing_copies)} copies`), names.map(n => [h('div', null, PHA.label(n)), h('div', null, money(d.production[n]))])), h('p', { class: 'small muted mt' }, 'Scaled by each scenario\'s sales volume and cost inflation assumptions.'))));
    };
    body.replaceChildren(h('div', { class: 'card mb' }, h('h2', null, 'Scenario assumptions'), f.el, h('div', { class: 'mt' }, h('button', { class: 'btn primary', onclick: run }, 'Run projection'))), out);
    await run();
  }

  // ======================= REPORTS CENTRE =======================
  PHA.pages.reports = async (root, [id]) => {
    const cat = await PHA.get('/api/reports');
    if (!id) {
      const groups = [...new Set(cat.map(c => c.group))];
      root.replaceChildren(PHA.pageHead('Financial Reports', 'Generated automatically from posted ledger entries. Filter by date, account, department or title and export to PDF, Excel or CSV.'),
        h('div', { class: 'grid g2' }, groups.map(g => PHA.card(g, h('div', { style: { display: 'grid', gap: '6px' } }, cat.filter(c => c.group === g).map(c => c.allowed ? h('a', { href: `#/reports/${c.id}`, class: 'row', style: { justifyContent: 'space-between', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: '8px' } }, h('span', null, c.name), h('span', { class: 'muted' }, '›'))
          : h('div', { class: 'row muted', style: { justifyContent: 'space-between', padding: '8px 10px', border: '1px dashed var(--line)', borderRadius: '8px' }, title: 'Restricted for your account' }, h('span', null, c.name), h('span', { class: 'small' }, '🔒 restricted'))))))));
      return;
    }
    const def = cat.find(c => c.id === id.split('?')[0]);
    if (!def) throw new Error('Report not found');
    const qp = new URLSearchParams(location.hash.split('?')[1] || '');
    const today = PHA.today();
    const defaults = { from: PHA.yearStart(), to: today, as_of: today, month: today.slice(0, 7), year: today.slice(0, 4), quarter: String(Math.floor((+today.slice(5, 7) - 1) / 3) + 1) };
    const budgets = def.params.includes('budget_id') ? await PHA.get('/api/budgets') : [];
    const P = {
      from: { label: 'From', type: 'date' }, to: { label: 'To', type: 'date' }, as_of: { label: 'As at', type: 'date' }, month: { label: 'Month', type: 'month' }, year: { label: 'Year', type: 'number' },
      quarter: { label: 'Quarter', type: 'select', options: ['1', '2', '3', '4'].map(q => ({ value: q, label: `Q${q}` })), placeholder: false },
      department_id: { label: 'Department', type: 'select', options: PHA.opts.list('departments'), placeholder: 'All departments' }, title_id: { label: 'Publication title', type: 'select', options: PHA.opts.list('titles', 'title'), placeholder: 'All titles' },
      account_id: { label: 'Account', type: 'select', options: PHA.opts.accounts(), placeholder: 'All accounts' }, channel: { label: 'Sales channel', type: 'select', options: L().channels.map(c => ({ value: c, label: c })), placeholder: 'All channels' },
      customer_id: { label: 'Customer', type: 'select', options: PHA.opts.list('customers'), placeholder: 'All customers' }, register_id: { label: 'Bank account', type: 'select', options: PHA.opts.registers(['bank', 'mobile_money']), placeholder: 'All bank accounts' },
      budget_id: { label: 'Budget', type: 'select', options: budgets.map(b => ({ value: b.id, label: `${b.name} (${b.scenario})` })), placeholder: 'Latest approved' },
      compare: { label: 'Comparison', type: 'select', placeholder: false, options: [{ value: 'prior', label: 'Prior period' }, { value: 'none', label: 'None' }] },
    };
    const vals = {}; for (const p of def.params) vals[p] = qp.get(p) || defaults[p] || '';
    const f = PHA.form(def.params.map(p => ({ name: p, ...P[p] })), vals);
    f.el.className = 'filters';
    const out = h('div');
    const params = () => { const v = f.values(); if (v.month && v.month.length === 7) v.month = v.month; return v; };
    const run = async () => {
      out.replaceChildren(PHA.loading());
      try {
        const r = await PHA.get(`/api/reports/${def.id}` + PHA.qs(params()));
        const cols = r.columns.map(c => ({ ...c, sortable: false, render: c.type && c.type !== 'text' && c.type !== 'date' ? (row) => { const v = row[c.key]; if (v === null || v === undefined || v === '') return ''; if (row._pct && c.type === 'money') return PHA.pct(v); if (c.type === 'money') return money(v, { symbol: false }); if (c.type === 'pct') return PHA.pct(v); return PHA.num(v); } : c.type === 'date' ? (row) => row[c.key] ? PHA.date(row[c.key]) : '' : (row) => h('span', { style: { paddingLeft: (row._indent || 0) * 16 + 'px' } }, row[c.key] ?? '') }));
        out.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'print-only' }, h('div', { class: 'small muted' }, PHA.state.me.company.name)), h('h2', null, r.title), h('div', { class: 'muted mb' }, r.subtitle),
          r.summary && r.summary.balanced !== undefined ? h('div', { class: `notice mb ${r.summary.balanced ? 'good' : 'bad'}` }, r.summary.balanced ? 'Balanced ✓' : 'Not balanced') : null,
          PHA.table(cols, r.rows, { noTools: true, paginate: false }),
          (r.notes || []).length ? h('div', { class: 'mt small muted' }, r.notes.map(n => h('div', null, n))) : null,
          h('div', { class: 'small muted mt' }, `Generated ${new Date().toLocaleString('en-GB')} by ${PHA.state.me.user.full_name} from posted ledger entries.`)));
      } catch (e) { out.replaceChildren(PHA.errorBox(e)); }
    };
    const exp = (fmt) => PHA.download('GET', `/api/reports/${def.id}/export` + PHA.qs({ ...params(), format: fmt }));
    root.replaceChildren(PHA.pageHead(def.name, h('a', { href: '#/reports' }, '← All reports'),
      PHA.can('reports', 'export') ? [h('button', { class: 'btn', onclick: () => exp('pdf') }, 'PDF'), h('button', { class: 'btn', onclick: () => exp('xlsx') }, 'Excel'), h('button', { class: 'btn', onclick: () => exp('csv') }, 'CSV')] : null,
      PHA.can('reports', 'print') ? h('button', { class: 'btn', onclick: () => window.print() }, 'Print') : null),
      h('div', { class: 'card mb no-print' }, f.el, h('button', { class: 'btn primary', onclick: run, style: { marginTop: '6px' } }, 'Generate report')), out);
    await run();
  };
})();
