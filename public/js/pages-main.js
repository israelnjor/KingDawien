'use strict';
// Dashboard, approvals inbox, management insights, my account.
(() => {
  const { h, money, pct } = PHA;
  const C = () => PHA.charts;

  PHA.pages.dashboard = async (root) => {
    const today = PHA.today();
    const state = { from: PHA.yearStart(), to: today };
    const presets = [['This month', today.slice(0, 7) + '-01', today], ['This quarter', `${today.slice(0, 4)}-${String(Math.floor((+today.slice(5, 7) - 1) / 3) * 3 + 1).padStart(2, '0')}-01`, today], ['Year to date', PHA.yearStart(), today], ['Last year', `${+today.slice(0, 4) - 1}-01-01`, `${+today.slice(0, 4) - 1}-12-31`]];
    const fromI = h('input', { type: 'date', value: state.from }), toI = h('input', { type: 'date', value: state.to });
    const body = h('div');
    const filters = h('div', { class: 'filters no-print' }, h('div', { class: 'field' }, h('label', null, 'From'), fromI), h('div', { class: 'field' }, h('label', null, 'To'), toI),
      h('button', { class: 'btn primary', onclick: () => { state.from = fromI.value; state.to = toI.value; load(); } }, 'Apply'),
      presets.map(([l, f, t]) => h('button', { class: 'btn small', onclick: () => { fromI.value = f; toI.value = t; state.from = f; state.to = t; load(); } }, l)));
    root.replaceChildren(PHA.pageHead('Executive Financial Dashboard', `Welcome, ${PHA.state.me.user.full_name.split(' ')[0]}. Figures come from posted, approved transactions only.`, h('button', { class: 'btn', onclick: () => window.print() }, 'Print')), filters, body);
    async function load() {
      body.replaceChildren(PHA.loading());
      const d = await PHA.get('/api/dashboard' + PHA.qs({ from: state.from, to: state.to }));
      const K = d.kpis; const k = [];
      if (K.revenue !== undefined) k.push(PHA.kpi('Total revenue', money(K.revenue), { tone: 'green', hint: `${PHA.date(d.from)} – ${PHA.date(d.to)}` }));
      if (K.expenses !== undefined) k.push(PHA.kpi('Total expenses', money(K.expenses), { tone: 'amber', hint: 'Cost of sales + operating + other' }));
      if (K.gross_profit !== undefined) k.push(PHA.kpi('Gross profit', money(K.gross_profit), { hint: `Margin ${pct(K.gross_margin)}` }));
      if (K.net_profit !== undefined) k.push(PHA.kpi('Net profit', money(K.net_profit), { tone: K.net_profit >= 0 ? 'green' : 'red', hint: `Margin ${pct(K.net_margin)}` }));
      if (K.cash_on_hand !== undefined) k.push(PHA.kpi('Cash at hand', money(K.cash_on_hand)));
      if (K.bank_total !== undefined) k.push(PHA.kpi('Bank balances', money(K.bank_total), { hint: `${d.lists.banks.length} accounts incl. MoMo` }));
      if (K.petty_cash !== undefined) k.push(PHA.kpi('Petty cash balance', money(K.petty_cash)));
      if (K.receivables !== undefined) k.push(PHA.kpi('Outstanding customer payments', money(K.receivables), { tone: K.overdue_receivables > 0 ? 'amber' : '', hint: `${money(K.overdue_receivables)} overdue` }));
      if (K.payables !== undefined) k.push(PHA.kpi('Outstanding supplier payments', money(K.payables), { hint: `Royalties payable ${money(K.royalties_payable)}` }));
      if (K.my_sales_month !== undefined) k.push(PHA.kpi('My sales this month', money(K.my_sales_month), { hint: `${K.my_invoices_month} invoices · today ${money(K.my_sales_today)}` }));
      if (d.pending) k.push(h('a', { href: '#/approvals', style: { textDecoration: 'none' } }, PHA.kpi('Awaiting approval', String(d.pending), { tone: 'amber', hint: 'Not yet in the ledger' })));
      const months = (d.charts.sales || d.charts.expenses || d.charts.profit || []).map(x => x.month);
      const charts = [];
      if (d.charts.sales || d.charts.expenses) charts.push(PHA.card('Monthly sales vs expenditure (12 months)', C().bars(months, [d.charts.sales && { name: 'Revenue', values: d.charts.sales.map(x => x.value), color: '#2E9E6B' }, d.charts.expenses && { name: 'Expenses', values: d.charts.expenses.map(x => x.value), color: '#1B2A4A' }].filter(Boolean))));
      if (d.charts.profit) charts.push(PHA.card('Profitability trend (net profit per month)', C().line(months, [{ name: 'Net profit', values: d.charts.profit.map(x => x.value), color: '#2E9E6B' }])));
      if (d.charts.budget) charts.push(PHA.card(`Budget vs actual — ${d.charts.budget.name}`, C().line(d.charts.budget.rows.map(r => r.month), [
        { name: 'Budget revenue', values: d.charts.budget.rows.map(r => r.budget_revenue), color: '#2E9E6B', dashed: true }, { name: 'Actual revenue', values: d.charts.budget.rows.map(r => r.actual_revenue), color: '#2E9E6B' },
        { name: 'Budget expenses', values: d.charts.budget.rows.map(r => r.budget_expenses), color: '#1B2A4A', dashed: true }, { name: 'Actual expenses', values: d.charts.budget.rows.map(r => r.actual_expenses), color: '#1B2A4A' }], { area: false })));
      if (d.charts.expense_mix && d.charts.expense_mix.length) charts.push(PHA.card('Where the money goes (top cost categories)', C().donut(d.charts.expense_mix)));
      if (d.charts.channels && d.charts.channels.length) charts.push(PHA.card('Sales by channel', C().hbars(d.charts.channels)));
      if (d.lists.top_titles && d.lists.top_titles.length) charts.push(PHA.card('Top-selling titles', PHA.table([{ key: 'title', label: 'Title' }, { key: 'units', label: 'Copies', type: 'number' }, { key: 'rev', label: 'Net sales (GHS)', type: 'money' }], d.lists.top_titles, { noTools: true, paginate: false })));
      if (d.lists.banks) charts.push(PHA.card('Bank & mobile money balances', PHA.table([{ key: 'name', label: 'Account' }, { key: 'bank', label: 'Bank' }, { key: 'balance', label: 'Balance (GHS)', type: 'money' }], d.lists.banks, { noTools: true, paginate: false })));
      if (d.lists.low_stock && d.lists.low_stock.length) charts.push(PHA.card('Low stock alerts', PHA.table([{ key: 'title', label: 'Title' }, { key: 'qty_on_hand', label: 'On hand', type: 'number' }, { key: 'reorder_level', label: 'Reorder at', type: 'number' }], d.lists.low_stock, { noTools: true, paginate: false })));
      if (d.recent && d.recent.length) charts.push(PHA.card('Latest ledger postings', PHA.table([{ key: 'date', label: 'Date', type: 'date' }, { key: 'ref', label: 'Ref' }, { key: 'description', label: 'Description' }, { key: 'total', label: 'Amount', type: 'money' }], d.recent, { noTools: true, paginate: false })));
      body.replaceChildren(h('div', { class: 'kpis' }, k), h('div', { class: 'grid g2 mt' }, charts),
        !k.length && !charts.length ? h('div', { class: 'card mt' }, h('p', { class: 'muted' }, 'Your account has no dashboard figures assigned. Use the menu to open the modules you work with.')) : null);
    }
    await load();
  };

  PHA.pages.approvals = async (root) => {
    const list = await PHA.get('/api/approvals');
    const routes = { sale: 'sales', receipt: 'customers', expense: 'expenses', supplier_payment: 'suppliers', pettycash: 'pettycash', bank: 'banking', print_run: 'inventory', stock_adjustment: 'inventory', royalty_payment: 'royalties', journal: 'journal' };
    const reload = () => PHA.pages.approvals(root);
    const tbl = PHA.table([
      { key: 'date', label: 'Date', type: 'date' }, { key: 'label', label: 'Type' }, { key: 'ref', label: 'Reference', render: r => h('span', null, r.ref, ' ', PHA.demoTag(r)) }, { key: 'description', label: 'Details' },
      { key: 'created_by', label: 'Submitted by' }, { key: 'amount', label: 'Amount (GHS)', type: 'money' },
      { key: 'can', label: 'Status', sortable: false, render: r => r.can_approve ? PHA.badge('You can approve', 'green') : h('span', { class: 'small muted' }, r.why_not || 'Awaiting approver') },
      { key: 'act', label: '', sortable: false, noExport: true, render: r => PHA.docActions(r.type, { ...r, status: 'pending', created_by: r.created_by_id }, r.module, reload) },
    ], list, { empty: 'Nothing is waiting for approval.', title: 'Pending approvals' });
    root.replaceChildren(PHA.pageHead('Approvals', 'Pending transactions are not included in any financial report until they are approved and posted.'), h('div', { class: 'notice mb' }, 'Approval rules, approval limits and the second-approver threshold are set by the Head Administrator in Settings → Approvals.'), PHA.card(null, tbl));
    PHA.refreshBadge();
  };

  PHA.pages.insights = async (root) => {
    const toI = h('input', { type: 'date', value: PHA.today() });
    const body = h('div');
    root.replaceChildren(PHA.pageHead('Management Insights', 'Plain-language explanations of how the publishing house is performing.', h('button', { class: 'btn', onclick: () => window.print() }, 'Print')),
      h('div', { class: 'filters no-print' }, h('div', { class: 'field' }, h('label', null, 'As at'), toI), h('button', { class: 'btn primary', onclick: () => load() }, 'Refresh')), body);
    async function load() {
      body.replaceChildren(PHA.loading());
      const d = await PHA.get('/api/insights' + PHA.qs({ to: toI.value }));
      body.replaceChildren(h('div', { class: 'grid g2' }, d.insights.map(i => h('div', { class: `card insight ${i.status}` },
        h('div', { class: 'card-head' }, h('h3', null, i.title), h('span', { class: 'spacer' }), PHA.badge(i.status === 'good' ? 'On track' : i.status === 'bad' ? 'Needs attention' : i.status === 'warn' ? 'Watch' : 'Info', i.status)),
        h('p', null, i.text),
        i.series ? C().line(i.series.map(s => s.month), [{ name: 'Revenue', values: i.series.map(s => s.value), color: '#2E9E6B' }], { height: 170 }) : null,
        i.bars && i.bars.length ? C().hbars(i.bars) : null))));
    }
    await load();
  };

  PHA.pages.profile = async (root) => {
    const me = PHA.state.me.user;
    const twofa = h('div');
    const draw2fa = () => {
      if (PHA.state.me.user.totp_enabled) twofa.replaceChildren(h('p', null, PHA.badge('Enabled', 'green'), ' Two-factor authentication protects your account.'), h('button', { class: 'btn danger', onclick: () => PHA.formModal({ title: 'Disable two-factor authentication', size: 'narrow', fields: [{ name: 'password', label: 'Confirm your password', type: 'password', required: true, full: true }], submit: async (v) => { await PHA.post('/api/auth/2fa/disable', v); PHA.state.me.user.totp_enabled = false; draw2fa(); PHA.toast('Two-factor authentication disabled'); } }) }, 'Disable'));
      else twofa.replaceChildren(h('p', { class: 'muted' }, 'Add a second step at sign-in using an authenticator app (Google Authenticator, Microsoft Authenticator, Authy…).'), h('button', { class: 'btn primary', onclick: async () => {
        const s = await PHA.post('/api/auth/2fa/setup');
        PHA.formModal({ title: 'Set up two-factor authentication', size: 'narrow', submitLabel: 'Enable', intro: h('div', null, h('p', null, '1. In your authenticator app choose "Enter a setup key" and type this key:'), h('div', { class: 'secret mb' }, s.secret.replace(/(.{4})/g, '$1 ')), h('p', { class: 'small muted' }, 'Account: ', me.username, ' · Time-based · 6 digits'), h('p', null, '2. Enter the 6-digit code shown by the app:')),
          fields: [{ name: 'code', label: 'Verification code', required: true, full: true }], submit: async (v) => { await PHA.post('/api/auth/2fa/enable', v); PHA.state.me.user.totp_enabled = true; draw2fa(); PHA.toast('Two-factor authentication enabled'); } });
      } }, 'Set up two-factor authentication'));
    };
    draw2fa();
    const pw = PHA.form([{ name: 'current_password', label: 'Current password', type: 'password', required: true }, { name: 'new_password', label: 'New password', type: 'password', required: true, help: 'At least 10 characters with letters and numbers' }, { name: 'confirm', label: 'Confirm new password', type: 'password', required: true }]);
    const perms = me.permissions;
    root.replaceChildren(PHA.pageHead('My account', `${me.full_name} · ${perms.role}`),
      h('div', { class: 'grid g2' },
        PHA.card('Change password', pw.el, h('div', { class: 'mt' }, h('button', { class: 'btn primary', onclick: async () => { try { const v = pw.validate(); if (v.new_password !== v.confirm) throw new Error('Passwords do not match'); await PHA.post('/api/auth/change-password', v); PHA.toast('Password changed; other sessions signed out'); } catch (e) { PHA.toast(e.message, 'error'); } } }, 'Update password'))),
        PHA.card('Two-factor authentication', twofa),
        PHA.card('My access', h('div', { class: 'kv' }, h('div', null, 'Username'), h('div', null, me.username), h('div', null, 'Role'), h('div', null, perms.role), h('div', null, 'Approval limit'), h('div', null, perms.approvalLimit === null ? 'Unlimited' : money(perms.approvalLimit / 100)),
          h('div', null, 'Modules'), h('div', null, Object.entries(perms.perms).filter(([, a]) => a.length).map(([m, a]) => h('div', { class: 'small' }, h('strong', null, PHA.state.lookups.modules[m]), ': ', a.join(', ')))),
          h('div', null, 'Restricted information'), h('div', null, perms.scopes.length ? perms.scopes.map(s => h('div', { class: 'small' }, '✓ ', PHA.state.lookups.scopes[s])) : 'None')))));
  };
})();
