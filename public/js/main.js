'use strict';
// Application shell: sign-in flow, navigation, routing and inactivity timeout.
(() => {
  const { h } = PHA;
  const NAV = [
    { group: 'Overview' },
    { id: 'dashboard', label: 'Dashboard', ico: '▦', module: 'dashboard' },
    { id: 'approvals', label: 'Approvals', ico: '✓', any: true },
    { id: 'insights', label: 'Management Insights', ico: '◔', module: 'insights' },
    { group: 'Transactions' },
    { id: 'sales', label: 'Sales & Revenue', ico: '₵', module: 'sales' },
    { id: 'customers', label: 'Customers & Receivables', ico: '☺', module: 'receivables' },
    { id: 'expenses', label: 'Expenses', ico: '⇣', module: 'expenses' },
    { id: 'suppliers', label: 'Suppliers & Payables', ico: '⇡', module: 'payables' },
    { id: 'pettycash', label: 'Petty Cash', ico: '◍', module: 'pettycash' },
    { id: 'banking', label: 'Banking & Cash', ico: '⌂', module: 'banking' },
    { group: 'Publishing' },
    { id: 'inventory', label: 'Inventory & Production', ico: '▤', module: 'inventory' },
    { id: 'royalties', label: 'Authors & Royalties', ico: '✎', module: 'royalties' },
    { group: 'Accounting' },
    { id: 'accounts', label: 'Chart of Accounts', ico: '≡', module: 'accounts' },
    { id: 'journal', label: 'Journal & Ledger', ico: '⧉', module: 'journal' },
    { id: 'budgets', label: 'Budgets & Projections', ico: '◇', module: 'budgets' },
    { id: 'reports', label: 'Financial Reports', ico: '▥', module: 'reports' },
    { group: 'Administration' },
    { id: 'users', label: 'User Management', ico: '⚿', module: 'users' },
    { id: 'audit', label: 'Audit Trail', ico: '⌕', module: 'audit' },
    { id: 'settings', label: 'Settings', ico: '⚙', module: 'settings', alsoModule: 'backup' },
  ];

  // ---------- Auth pages ----------
  function authLayout(box) {
    return h('div', { class: 'auth-page' },
      h('div', { class: 'auth-hero' },
        h('div', { class: 'row' }, h('img', { src: './favicon.svg', width: 40, height: 40, alt: '' }), h('strong', { style: { color: '#fff', fontSize: '16px' } }, 'Publishing House Accounts')),
        h('div', null, h('h1', null, 'Complete financial control, from the daily sale to the annual plan.'),
          h('ul', null, h('li', null, 'Automatic double-entry bookkeeping'), h('li', null, 'Sales, expenses, petty cash and banking'), h('li', null, 'Inventory, print runs and author royalties'), h('li', null, 'Budgets, projections and 20 financial reports'))),
        h('div', { class: 'small', style: { color: '#93a3c6' } }, 'Amounts in Ghana cedis (GHS) · Every action is recorded in the audit trail')),
      h('div', { class: 'auth-form' }, box));
  }
  async function loginPage(app) {
    const f = PHA.form([{ name: 'username', label: 'Username or email', required: true, full: true, autocomplete: 'username' }, { name: 'password', label: 'Password', type: 'password', required: true, full: true, autocomplete: 'current-password' }]);
    f.el.classList.remove('form');
    const err = h('div', { class: 'notice bad hidden mb' });
    const submit = async (e) => {
      e && e.preventDefault(); err.classList.add('hidden');
      try {
        const v = f.validate(); const r = await PHA.post('/api/auth/login', v);
        if (r.needs2fa) return twoFactorPage(app);
        await boot();
      } catch (ex) { err.textContent = ex.message; err.classList.remove('hidden'); }
    };
    let demo = null;
    try { const st = await fetch('/api/auth/me', { headers: { 'X-PHA-Request': '1' } }); if (st.ok) return boot(); } catch { }
    try { const info = await (await fetch('/api/public-info')).json();
      if (info.demo) demo = h('div', { class: 'notice mt small' }, h('strong', null, 'Demonstration mode. '), 'Sample sign-ins: ', info.demo_accounts.map((a, i) => [i ? ', ' : '', h('code', null, a.username), ` (${a.role})`]), `. Password for all except admin: ${info.demo_password}.`); } catch { }
    const box = h('form', { class: 'auth-box', onsubmit: submit }, h('h1', null, 'Sign in'), h('p', { class: 'muted' }, 'Use your own individual account. Never share your password.'), err, f.el,
      h('button', { class: 'btn primary', type: 'submit' }, 'Sign in'),
      h('p', { class: 'small', style: { textAlign: 'center' } }, h('a', { href: '#/forgot' }, 'Forgot password?')), demo);
    app.replaceChildren(authLayout(box));
  }
  function twoFactorPage(app) {
    const inp = h('input', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, placeholder: '6-digit code' });
    const err = h('div', { class: 'notice bad hidden mb' });
    const box = h('form', { class: 'auth-box', onsubmit: async (e) => { e.preventDefault(); try { await PHA.post('/api/auth/2fa/verify', { code: inp.value }); await boot(); } catch (ex) { err.textContent = ex.message; err.classList.remove('hidden'); } } },
      h('h1', null, 'Two-factor verification'), h('p', { class: 'muted' }, 'Enter the code from your authenticator app.'), err, h('div', { class: 'field' }, inp), h('button', { class: 'btn primary', type: 'submit' }, 'Verify'));
    app.replaceChildren(authLayout(box)); inp.focus();
  }
  function forgotPage(app) {
    const f = PHA.form([{ name: 'username', label: 'Username or email', required: true, full: true }]); f.el.classList.remove('form');
    const msg = h('div', { class: 'notice hidden mb' });
    app.replaceChildren(authLayout(h('form', { class: 'auth-box', onsubmit: async (e) => { e.preventDefault(); try { const r = await PHA.post('/api/auth/forgot', f.validate()); msg.textContent = r.message; msg.classList.remove('hidden'); } catch (ex) { PHA.toast(ex.message, 'error'); } } },
      h('h1', null, 'Reset password'), h('p', { class: 'muted' }, 'A one-hour reset link will be issued for your account. Your administrator can also reset your password.'), msg, f.el, h('button', { class: 'btn primary', type: 'submit' }, 'Request reset link'), h('p', { class: 'small' }, h('a', { href: '#/login' }, '← Back to sign in')))));
  }
  function resetPage(app) {
    const token = new URLSearchParams(location.hash.split('?')[1] || '').get('token');
    const f = PHA.form([{ name: 'new_password', label: 'New password', type: 'password', required: true, full: true, help: 'At least 10 characters with letters and numbers' }, { name: 'confirm', label: 'Confirm new password', type: 'password', required: true, full: true }]); f.el.classList.remove('form');
    app.replaceChildren(authLayout(h('form', { class: 'auth-box', onsubmit: async (e) => { e.preventDefault(); try { const v = f.validate(); if (v.new_password !== v.confirm) throw new Error('Passwords do not match'); await PHA.post('/api/auth/reset', { token, new_password: v.new_password }); PHA.toast('Password changed. Please sign in.'); location.hash = '#/login'; } catch (ex) { PHA.toast(ex.message, 'error'); } } },
      h('h1', null, 'Choose a new password'), f.el, h('button', { class: 'btn primary', type: 'submit' }, 'Set password'))));
  }
  function changePasswordPage(app, forced) {
    const f = PHA.form([{ name: 'current_password', label: forced ? 'Temporary password' : 'Current password', type: 'password', required: true, full: true }, { name: 'new_password', label: 'New password', type: 'password', required: true, full: true, help: 'At least 10 characters, letters and numbers, not containing your username' }, { name: 'confirm', label: 'Confirm new password', type: 'password', required: true, full: true }]); f.el.classList.remove('form');
    app.replaceChildren(authLayout(h('form', { class: 'auth-box', onsubmit: async (e) => { e.preventDefault(); try { const v = f.validate(); if (v.new_password !== v.confirm) throw new Error('Passwords do not match'); await PHA.post('/api/auth/change-password', v); PHA.toast('Password changed'); location.hash = '#/dashboard'; await boot(); } catch (ex) { PHA.toast(ex.message, 'error'); } } },
      h('h1', null, 'Change your password'), h('p', { class: 'muted' }, 'For security you must replace your temporary password before continuing.'), f.el, h('button', { class: 'btn primary', type: 'submit' }, 'Change password'),
      h('p', { class: 'small' }, h('a', { href: '#', onclick: async (e) => { e.preventDefault(); await PHA.post('/api/auth/logout'); location.hash = '#/login'; route(); } }, 'Sign out')))));
  }

  // ---------- Shell ----------
  function navAllowed(n) { if (n.any) return true; return PHA.can(n.module, 'view') || (n.alsoModule && PHA.can(n.alsoModule, 'view')); }
  function shell(app) {
    const me = PHA.state.me;
    const items = []; let pendingGroup = null;
    for (const n of NAV) {
      if (n.group) { pendingGroup = n.group; continue; }
      if (!navAllowed(n)) continue;
      if (pendingGroup) { items.push(h('div', { class: 'group' }, pendingGroup)); pendingGroup = null; }
      items.push(h('a', { href: `#/${n.id}`, id: `nav-${n.id}`, 'data-id': n.id }, h('span', { class: 'ico' }, n.ico), n.label, n.id === 'approvals' ? h('span', { class: `badge amber ${me.pending_approvals ? '' : 'hidden'}` }, me.pending_approvals) : null));
    }
    const initials = me.user.full_name.split(/\s+/).map(x => x[0]).slice(0, 2).join('').toUpperCase();
    const content = h('div', { class: 'content', id: 'content' });
    const shellEl = h('div', { class: 'shell' },
      h('aside', { class: 'sidebar' }, h('div', { class: 'brand' }, h('img', { src: './favicon.svg', alt: '' }), h('div', null, me.company.name, h('small', null, 'Accounting Management System'))), h('nav', { class: 'nav' }, items)),
      h('div', { class: 'main' },
        me.demo ? h('div', { class: 'demo-banner' }, '⚠ Demonstration data is loaded. Records marked DEMO are samples, not company records. The Head Administrator can remove them under Settings → Demo data.') : null,
        h('header', { class: 'topbar' }, h('button', { class: 'btn small menu-btn', 'aria-label': 'Menu', onclick: () => shellEl.classList.toggle('nav-open') }, '☰'), h('div', { class: 'title', id: 'page-title' }), h('div', { class: 'spacer' }),
          h('div', { class: 'user' }, h('div', { class: 'name right' }, h('div', { style: { fontWeight: 600 } }, me.user.full_name), h('div', { class: 'small muted' }, me.user.permissions.role)), h('div', { class: 'avatar' }, initials),
            h('a', { class: 'btn small', href: '#/profile' }, 'My account'), h('button', { class: 'btn small', onclick: logout }, 'Sign out'))),
        content));
    app.replaceChildren(shellEl);
    shellEl.querySelector('.sidebar').addEventListener('click', (e) => { if (e.target.closest('a')) shellEl.classList.remove('nav-open'); });
  }
  async function logout() { try { await PHA.post('/api/auth/logout'); } catch { } PHA.state.me = null; location.hash = '#/login'; route(); }
  PHA.logout = logout;

  // ---------- Router ----------
  async function route() {
    const app = document.getElementById('app');
    const [path] = location.hash.replace(/^#\/?/, '').split('?');
    const page = path.split('/')[0] || 'dashboard';
    if (page === 'login') return loginPage(app);
    if (page === 'forgot') return forgotPage(app);
    if (page === 'reset') return resetPage(app);
    if (!PHA.state.me) return boot();
    if (page === 'change-password' || PHA.state.me.user.must_change_password) return changePasswordPage(app, PHA.state.me.user.must_change_password);
    if (!document.getElementById('content')) shell(app);
    document.querySelectorAll('.nav a').forEach(a => a.classList.toggle('active', a.dataset.id === page));
    const nav = NAV.find(n => n.id === page);
    document.getElementById('page-title').textContent = nav ? nav.label : PHA.label(page);
    const content = document.getElementById('content');
    const fn = PHA.pages[page];
    if (!fn) { content.replaceChildren(h('div', { class: 'card' }, h('h2', null, 'Page not found'))); return; }
    if (nav && !navAllowed(nav)) { content.replaceChildren(h('div', { class: 'card' }, h('h2', null, 'Access restricted'), h('p', { class: 'muted' }, 'Your account does not have permission to open this module. Contact the Head Administrator if you need access.'))); return; }
    content.replaceChildren(PHA.loading());
    try { await fn(content, path.split('/').slice(1)); } catch (e) { content.replaceChildren(PHA.errorBox(e)); }
    window.scrollTo(0, 0);
  }
  PHA.route = route;

  async function boot() {
    try {
      PHA.state.me = await PHA.get('/api/auth/me');
      await PHA.reloadLookups().catch(() => { PHA.state.lookups = { accounts: [], registers: [], departments: [], currencies: [], tax_rates: [], channels: [], customers: [], suppliers: [], authors: [], titles: [], users: [], periods: [], fiscal_years: [] }; });
      document.getElementById('app').replaceChildren();
      if (['', '#/', '#/login', '#'].includes(location.hash)) location.hash = '#/dashboard'; else route();
    } catch (e) {
      if (e.status === 403) { PHA.state.me = { user: { must_change_password: true } }; return changePasswordPage(document.getElementById('app'), true); }
      location.hash = '#/login'; loginPage(document.getElementById('app'));
    }
  }

  // ---------- Inactivity timeout (server also enforces it) ----------
  PHA.lastActivity = Date.now();
  ['click', 'keydown', 'mousemove', 'touchstart'].forEach(ev => document.addEventListener(ev, () => { PHA.lastLocal = Date.now(); }, { passive: true }));
  PHA.lastLocal = Date.now();
  let warned = false;
  setInterval(async () => {
    if (!PHA.state.me || !PHA.state.me.idle_minutes) return;
    const idleMs = Date.now() - PHA.lastLocal; const limit = PHA.state.me.idle_minutes * 60e3;
    if (idleMs > limit) { PHA.toast('You were signed out after a period of inactivity.', 'warn'); warned = false; await logout(); }
    else if (idleMs > limit - 60e3 && !warned) { warned = true; PHA.toast('You will be signed out in 1 minute due to inactivity.', 'warn'); }
    else if (idleMs < limit - 60e3) { warned = false; if (Date.now() - PHA.lastActivity > 120e3) { PHA.get('/api/auth/me').catch(() => { }); } }
  }, 15e3);

  if (window.PHA_STATIC_DEMO) PHA.showDemoPreview();
  else {
    window.addEventListener('hashchange', route);
    boot();
  }
})();
