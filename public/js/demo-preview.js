'use strict';
(() => {
  const { h } = PHA;
  const groups = [
    { title: 'Overview', pages: [['dashboard', 'Dashboard', '▦'], ['approvals', 'Approvals', '✓'], ['insights', 'Management Insights', '◔']] },
    { title: 'Transactions', pages: [['sales', 'Sales & Revenue', '₵'], ['customers', 'Customers & Receivables', '☺'], ['expenses', 'Expenses', '⇣'], ['suppliers', 'Suppliers & Payables', '⇡'], ['pettycash', 'Petty Cash', '◍'], ['banking', 'Banking & Cash', '⌂']] },
    { title: 'Publishing', pages: [['inventory', 'Inventory & Production', '▤'], ['royalties', 'Authors & Royalties', '✎']] },
    { title: 'Accounting', pages: [['accounts', 'Chart of Accounts', '≡'], ['journal', 'Journal & Ledger', '⧉'], ['budgets', 'Budgets & Projections', '◇'], ['reports', 'Financial Reports', '▥']] },
    { title: 'Administration', pages: [['users', 'User Management', '⚿'], ['audit', 'Audit Trail', '⌕'], ['settings', 'Settings', '⚙']] },
  ];

  const transactionColumns = [
    { key: 'date', label: 'Date', type: 'date' },
    { key: 'reference', label: 'Reference' },
    { key: 'description', label: 'Description' },
    { key: 'party', label: 'Customer / payee' },
    { key: 'amount', label: 'Amount (GHS)', type: 'money' },
    { key: 'status', label: 'Status', render: (r) => h('span', null, PHA.badge(r.status), ' ', PHA.demoTag(r)) },
  ];
  const sampleTransactions = [
    { date: '2026-12-18', reference: 'SAL-0264', description: 'Bookseller order — December', party: 'Adinkra Books Ltd', amount: 8420, status: 'posted', is_demo: true },
    { date: '2026-12-17', reference: 'EXP-0187', description: 'December printing and binding', party: 'Kumasi Print Works', amount: 12600, status: 'pending', is_demo: true },
    { date: '2026-12-16', reference: 'SAL-0263', description: 'Online direct sales', party: 'Online customers', amount: 3150, status: 'posted', is_demo: true },
    { date: '2026-12-15', reference: 'PAY-0091', description: 'Author royalty payment', party: 'Ama Mensah', amount: 1840, status: 'approved', is_demo: true },
  ];
  const pageInfo = {
    approvals: ['Approvals', 'Sample items awaiting review.', 'Draft'],
    sales: ['Sales & Revenue', 'Sales from the demo company across its publishing channels.', 'Posted'],
    customers: ['Customers & Receivables', 'Example customer balances and recent activity.', 'Active'],
    expenses: ['Expenses', 'Example operating costs and approval status.', 'Pending'],
    suppliers: ['Suppliers & Payables', 'Example suppliers and outstanding balances.', 'Active'],
    pettycash: ['Petty Cash', 'Example petty-cash vouchers and replenishments.', 'Posted'],
    banking: ['Banking & Cash', 'Example bank and mobile-money activity.', 'Reconciled'],
    inventory: ['Inventory & Production', 'Example titles, print runs, and stock levels.', 'In stock'],
    royalties: ['Authors & Royalties', 'Example royalty accruals and author balances.', 'Accrued'],
    accounts: ['Chart of Accounts', 'A sample of the publishing house chart of accounts.', 'Active'],
    journal: ['Journal & Ledger', 'Example balanced journal activity.', 'Posted'],
    budgets: ['Budgets & Projections', 'Illustrative annual budget figures.', 'Approved'],
    reports: ['Financial Reports', 'Sample reports available in the full application.', 'Available'],
    users: ['User Management', 'Example roles shown for demonstration only.', 'Active'],
    audit: ['Audit Trail', 'Example audit events from the fictional demo company.', 'Recorded'],
  };
  const sampleRows = {
    approvals: [
      { date: '2026-12-17', reference: 'EXP-0187', description: 'December printing and binding', party: 'Kumasi Print Works', amount: 12600, status: 'pending', is_demo: true },
      { date: '2026-12-14', reference: 'SAL-0261', description: 'Institutional book order', party: 'Cape Coast College', amount: 4920, status: 'pending', is_demo: true },
    ],
    customers: [
      { date: '2026-12-18', reference: 'CUS-0012', description: 'Adinkra Books Ltd', party: 'Open balance', amount: 8420, status: 'active', is_demo: true },
      { date: '2026-12-17', reference: 'CUS-0024', description: 'Cape Coast College', party: 'Open balance', amount: 4920, status: 'active', is_demo: true },
    ],
    expenses: [sampleTransactions[1], { date: '2026-12-12', reference: 'EXP-0186', description: 'Office utilities', party: 'Electricity Company', amount: 980, status: 'posted', is_demo: true }],
    suppliers: [
      { date: '2026-12-17', reference: 'SUP-0008', description: 'Kumasi Print Works', party: 'Open bill', amount: 12600, status: 'active', is_demo: true },
      { date: '2026-12-10', reference: 'SUP-0011', description: 'Paperline Ghana', party: 'Open bill', amount: 3750, status: 'active', is_demo: true },
    ],
    pettycash: [
      { date: '2026-12-16', reference: 'PC-0048', description: 'Courier delivery', party: 'Dispatch service', amount: 145, status: 'posted', is_demo: true },
      { date: '2026-12-12', reference: 'PC-0047', description: 'Office supplies', party: 'Stationery shop', amount: 230, status: 'posted', is_demo: true },
    ],
    banking: [
      { date: '2026-12-18', reference: 'BNK-0302', description: 'Bookseller deposit', party: 'GCB operating account', amount: 8420, status: 'reconciled', is_demo: true },
      { date: '2026-12-16', reference: 'BNK-0301', description: 'Mobile money sales', party: 'MTN MoMo', amount: 3150, status: 'reconciled', is_demo: true },
    ],
    inventory: [
      { date: '2026-12-18', reference: 'BK-0041', description: 'The River Between Us', party: 'Stock on hand: 486 copies', amount: 72, status: 'in stock', is_demo: true },
      { date: '2026-12-15', reference: 'BK-0038', description: 'Stories from the Coast', party: 'Stock on hand: 212 copies', amount: 55, status: 'in stock', is_demo: true },
    ],
    royalties: [
      { date: '2026-12-15', reference: 'ROY-0091', description: 'Ama Mensah — Q4 accrual', party: 'The River Between Us', amount: 1840, status: 'accrued', is_demo: true },
      { date: '2026-12-10', reference: 'ROY-0090', description: 'Kofi Asare — Q4 accrual', party: 'Stories from the Coast', amount: 1260, status: 'accrued', is_demo: true },
    ],
    accounts: [
      { date: '—', reference: '1010', description: 'Operating bank account', party: 'Asset', amount: 68420, status: 'active', is_demo: true },
      { date: '—', reference: '4010', description: 'Book sales revenue', party: 'Revenue', amount: 0, status: 'active', is_demo: true },
    ],
    journal: [
      { date: '2026-12-18', reference: 'JE-0264', description: 'Bookseller order — December', party: 'Sales journal', amount: 8420, status: 'posted', is_demo: true },
      { date: '2026-12-17', reference: 'JE-0263', description: 'Printing and binding', party: 'Expense journal', amount: 12600, status: 'pending', is_demo: true },
    ],
    budgets: [
      { date: '2026', reference: 'BUD-2026', description: 'Book sales', party: 'Annual budget', amount: 482000, status: 'approved', is_demo: true },
      { date: '2026', reference: 'BUD-2026', description: 'Printing costs', party: 'Annual budget', amount: 164000, status: 'approved', is_demo: true },
    ],
    reports: [
      { date: '2026-12-28', reference: 'RPT-01', description: 'Income Statement', party: 'Financial statements', amount: 0, status: 'available', is_demo: true },
      { date: '2026-12-28', reference: 'RPT-02', description: 'Balance Sheet', party: 'Financial statements', amount: 0, status: 'available', is_demo: true },
    ],
    users: [
      { date: '—', reference: 'admin', description: 'Ama Owusu', party: 'Head Administrator', amount: 0, status: 'active', is_demo: true },
      { date: '—', reference: 'accountant', description: 'Demo Accountant', party: 'Accountant', amount: 0, status: 'active', is_demo: true },
    ],
    audit: [
      { date: '2026-12-18', reference: 'EVT-4821', description: 'Posted sales receipt SAL-0264', party: 'admin', amount: 8420, status: 'recorded', is_demo: true },
      { date: '2026-12-17', reference: 'EVT-4820', description: 'Submitted expense EXP-0187', party: 'fmanager', amount: 12600, status: 'recorded', is_demo: true },
    ],
  };

  function currentPage() {
    const name = location.hash.replace(/^#\/?/, '').split('/')[0];
    return pageInfo[name] ? name : 'dashboard';
  }

  function drawTable(name) {
    return PHA.table(transactionColumns, sampleRows[name] || sampleTransactions, { search: false, pageSize: 8, print: false });
  }

  function drawContent(page, content) {
    content.replaceChildren();
    if (page === 'dashboard') {
      content.append(
        h('div', { class: 'kpis mb' },
          PHA.kpi('Revenue this month', PHA.money(48620), { hint: 'Fictional demo figures', tone: 'green' }),
          PHA.kpi('Operating expenses', PHA.money(21340), { hint: 'Fictional demo figures' }),
          PHA.kpi('Cash and bank', PHA.money(68420), { hint: 'Sample balance', tone: 'green' }),
          PHA.kpi('Items for approval', '4', { hint: 'Sample workflow items', tone: 'amber' })),
        PHA.card('Recent demo activity', drawTable('dashboard')),
        h('p', { class: 'small muted mt' }, 'All figures and records on this page are fictional sample data.'));
      return;
    }
    if (page === 'insights') {
      content.append(
        PHA.card('Demo insights',
          h('div', { class: 'notice good mb' }, h('strong', null, 'Sales are ahead of plan. '), 'Year-to-date sample revenue is 8% above the fictional budget.'),
          h('div', { class: 'notice warn mb' }, h('strong', null, 'Review pending approvals. '), 'Two sample items are waiting for review.'),
          h('div', { class: 'notice' }, h('strong', null, 'Inventory reminder. '), 'One sample title is below its reorder point.')));
      return;
    }
    if (page === 'settings') {
      content.append(
        PHA.card('Demo company', h('div', { class: 'kv' },
          h('div', null, 'Company'), h('div', null, 'KINGDAWEN Publishing House Ltd (DEMO)'),
          h('div', null, 'Base currency'), h('div', null, 'Ghana cedi (GHS)'),
          h('div', null, 'Financial year'), h('div', null, 'January – December'),
          h('div', null, 'Mode'), h('div', null, 'Static read-only preview'))),
        PHA.card('About this preview', h('p', null, 'This GitHub Pages demo uses hard-coded fictional examples. It has no sign-in, database, or save operations.')));
      return;
    }
    content.append(PHA.card(pageInfo[page][0] + ' — sample records', drawTable(page)));
  }

  function render() {
    const active = currentPage();
    const app = document.getElementById('app');
    const content = h('div', { class: 'content', id: 'demo-content' });
    const links = [];
    for (const group of groups) {
      links.push(h('div', { class: 'group' }, group.title));
      for (const [id, label, icon] of group.pages) {
        links.push(h('a', { href: `#/${id}`, class: active === id ? 'active' : '', 'data-demo-page': id },
          h('span', { class: 'ico' }, icon), label));
      }
    }
    const shell = h('div', { class: 'shell' },
      h('aside', { class: 'sidebar' },
        h('div', { class: 'brand' }, h('img', { src: './favicon.svg', alt: '' }),
          h('div', null, 'KINGDAWEN Publishing', h('small', null, 'Demo accounts preview'))),
        h('nav', { class: 'nav' }, links)),
      h('div', { class: 'main' },
        h('div', { class: 'demo-banner' }, 'READ-ONLY DEMO · Fictional sample data · No login or backend required'),
        h('header', { class: 'topbar' },
          h('button', { class: 'btn small menu-btn', 'aria-label': 'Menu', onclick: () => shell.classList.toggle('nav-open') }, '☰'),
          h('div', { class: 'title' }, pageInfo[active] ? pageInfo[active][0] : 'Dashboard'),
          h('div', { class: 'spacer' }),
          h('span', { class: 'badge demo' }, 'DEMO PREVIEW')),
        content));
    app.replaceChildren(shell);
    shell.querySelector('.sidebar').addEventListener('click', (e) => {
      if (e.target.closest('a')) shell.classList.remove('nav-open');
    });
    drawContent(active, content);
  }

  PHA.showDemoPreview = () => {
    if (!location.hash) location.hash = '#/dashboard';
    render();
    window.addEventListener('hashchange', render);
  };
})();
