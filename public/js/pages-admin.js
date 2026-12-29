'use strict';
// Head Administrator control panel: users & roles, audit trail, system settings.
(() => {
  const { h, money } = PHA;
  const L = () => PHA.state.lookups;
  const me = () => PHA.state.me.user;
  const isSuper = () => !!me().permissions.isSuper;
  const showPassword = (title, user, pw) => PHA.modal({ title, size: 'narrow', body: h('div', null,
    h('p', null, `Give this temporary password to ${user} through a secure channel. It is shown only once, and they must change it at first sign-in.`),
    h('div', { class: 'code-box', style: { fontFamily: 'monospace', fontSize: '18px', padding: '12px', background: 'var(--soft)', borderRadius: '8px', textAlign: 'center', userSelect: 'all' } }, pw)),
  actions: [{ label: 'Copy', class: 'primary', close: false, onClick: async () => { try { await navigator.clipboard.writeText(pw); PHA.toast('Copied'); } catch { PHA.toast('Select the text and copy it manually', 'warn'); } return false; } }, { label: 'Done' }] });

  // Permission matrix editor (module × action) plus confidential scopes.
  function matrix(perms, scopes, { disabled = false, limitTo = null } = {}) {
    const lk = L(); const state = { perms: JSON.parse(JSON.stringify(perms || {})), scopes: new Set(scopes || []) };
    const mine = me().permissions;
    const holds = (m, a) => mine.isSuper || (mine.perms[m] || []).includes(a);
    const holdsScope = (s) => mine.isSuper || mine.scopes.includes(s);
    const tbl = h('table', { class: 'matrix' }, h('thead', null, h('tr', null, h('th', null, 'Module'), lk.actions.map(a => h('th', null, PHA.label(a))), h('th', null, 'All'))),
      h('tbody', null, Object.entries(lk.modules).map(([m, label]) => {
        const boxes = lk.actions.map(a => { const cb = h('input', { type: 'checkbox', checked: (state.perms[m] || []).includes(a), disabled: disabled || !holds(m, a), title: holds(m, a) ? '' : 'You cannot grant a permission you do not hold',
          onchange: (e) => { const s = new Set(state.perms[m] || []); e.target.checked ? s.add(a) : s.delete(a); state.perms[m] = [...s]; } }); return cb; });
        return h('tr', null, h('td', null, label), boxes.map(b => h('td', null, b)), h('td', null, disabled ? '' : h('button', { class: 'btn small', type: 'button', onclick: () => { const on = !boxes.every(b => b.checked || b.disabled); boxes.forEach((b, i) => { if (!b.disabled) b.checked = on; }); state.perms[m] = lk.actions.filter((a, i) => boxes[i].checked); } }, '±')));
      })));
    const sc = h('div', { class: 'grid g2', style: { gap: '4px' } }, Object.entries(lk.scopes).map(([s, label]) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: state.scopes.has(s), disabled: disabled || !holdsScope(s), onchange: (e) => e.target.checked ? state.scopes.add(s) : state.scopes.delete(s) }), label)));
    return { el: h('div', null, h('div', { class: 'table-wrap' }, tbl), h('h3', { class: 'mt' }, 'Confidential information'), h('p', { class: 'small muted' }, 'Without these, the figures are removed by the server before they reach the user — not just hidden on screen.'), sc),
      value: () => ({ permissions: Object.fromEntries(Object.entries(state.perms).filter(([, a]) => a.length)), scopes: [...state.scopes] }) };
  }

  // ======================= USERS & ROLES =======================
  PHA.pages.users = async (root, [tab = 'users']) => {
    const go = (t) => { location.hash = `#/users/${t}`; };
    const [d, roles] = await Promise.all([PHA.get('/api/users'), PHA.get('/api/roles')]);
    const reload = () => PHA.pages.users(root, [tab]);
    const s = d.stats;
    root.replaceChildren(PHA.pageHead('Users & Access Control', 'Create accounts, assign roles, set approval limits and restrict confidential information. All changes are enforced on the server and recorded in the audit trail.',
      PHA.can('users', 'create') ? h('button', { class: 'btn green', onclick: () => userForm(null, roles, reload) }, '+ New user') : null,
      PHA.can('users', 'create') ? h('button', { class: 'btn', onclick: () => roleForm(null, reload) }, '+ Custom role') : null),
      h('div', { class: 'kpis mb' }, PHA.kpi('Total users', s.total), PHA.kpi('Active', s.active, { tone: 'green' }), PHA.kpi('Deactivated', s.inactive), PHA.kpi('Locked out', s.locked, { tone: s.locked ? 'red' : '' }), PHA.kpi('Using 2FA', `${s.with_2fa} / ${s.active}`), PHA.kpi('Online now', s.online)),
      PHA.tabs([{ id: 'users', label: 'Users' }, { id: 'roles', label: 'Roles & permissions' }, { id: 'logins', label: 'Recent sign-ins' }], tab, go), h('div', { id: 'tab' }));
    const body = root.querySelector('#tab');
    if (tab === 'roles') {
      body.replaceChildren(PHA.card(null, PHA.table([{ key: 'name', label: 'Role', render: r => h('span', null, h('strong', null, r.name), r.is_super ? [' ', PHA.badge('full access', 'green')] : null, r.is_system ? [' ', PHA.badge('built-in', 'blue')] : [' ', PHA.badge('custom', 'amber')]) }, { key: 'description', label: 'Description' }, { key: 'modules', label: 'Modules', value: r => r.is_super ? 'All' : Object.keys(r.permissions).length },
        { key: 'scopes', label: 'Confidential access', value: r => r.is_super ? 'All' : r.scopes.length }, { key: 'default_approval_limit', label: 'Approval limit', render: r => r.is_super ? 'Unlimited' : r.default_approval_limit == null ? '—' : money(r.default_approval_limit) }, { key: 'user_count', label: 'Users', type: 'number' },
        { key: 'act', label: '', sortable: false, noExport: true, render: r => h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, h('button', { class: 'btn small', onclick: () => roleForm(r, reload) }, r.is_super || !PHA.can('users', 'edit') ? 'View' : 'Edit'),
          !r.is_system && PHA.can('users', 'delete') ? h('button', { class: 'btn small danger', onclick: async () => { if (await PHA.confirm('Delete role', `Delete the role "${r.name}"?`, { danger: true, okLabel: 'Delete' })) { await PHA.del(`/api/roles/${r.id}`); PHA.toast('Role deleted'); reload(); } } }, 'Delete') : null) }],
      roles, { exportModule: 'users', title: 'Roles' })));
    } else if (tab === 'logins') {
      body.replaceChildren(PHA.card(null, loginTable(d.recent_logins)));
    } else {
      body.replaceChildren(PHA.card(null, PHA.table([{ key: 'full_name', label: 'Name', render: u => h('div', null, h('strong', null, u.full_name), u.id === me().id ? h('span', { class: 'badge blue', style: { marginLeft: '6px' } }, 'you') : null, h('div', { class: 'small muted' }, `${u.username}${u.job_title ? ' · ' + u.job_title : ''}`)) },
        { key: 'email', label: 'Email' }, { key: 'role', label: 'Role', render: u => PHA.badge(u.role, u.is_super ? 'green' : 'blue') },
        { key: 'status', label: 'Status', value: u => u.is_active ? (u.locked ? 'locked' : 'active') : 'inactive', render: u => h('span', null, PHA.badge(u.is_active ? (u.locked ? 'locked' : 'active') : 'inactive', u.is_active ? (u.locked ? 'red' : 'green') : 'grey'), u.totp_enabled ? [' ', PHA.badge('2FA', 'blue')] : null, u.must_change_password ? [' ', PHA.badge('temp password', 'amber')] : null, u.overrides.length ? [' ', PHA.badge(`${u.overrides.length} override(s)`, 'amber')] : null) },
        { key: 'effective_approval_limit', label: 'Approval limit', render: u => u.is_super ? 'Unlimited' : u.effective_approval_limit == null ? '—' : money(u.effective_approval_limit) }, { key: 'last_login', label: 'Last sign-in', render: u => PHA.datetime(u.last_login) },
        { key: 'act', label: '', sortable: false, noExport: true, render: u => h('button', { class: 'btn small', onclick: () => userPanel(u, roles, reload) }, 'Manage') }],
      d.users, { exportModule: 'users', title: 'Users', onRow: u => userPanel(u, roles, reload) })));
    }
  };
  const loginTable = (rows) => PHA.table([{ key: 'ts', label: 'Time', render: r => PHA.datetime(r.ts) }, { key: 'username', label: 'User', render: r => r.full_name || r.username }, { key: 'event', label: 'Event', render: r => PHA.badge(r.event, /fail|locked|denied/.test(r.event) ? 'red' : /success|login/.test(r.event) ? 'green' : 'blue') }, { key: 'ip', label: 'IP address' }, { key: 'detail', label: 'Detail' }, { key: 'user_agent', label: 'Device', render: r => h('span', { class: 'small muted', title: r.user_agent }, String(r.user_agent || '').slice(0, 40)) }],
    rows, { exportModule: 'audit', title: 'Sign-in history' });

  function userForm(u, roles, done) {
    const assignable = roles.filter(r => isSuper() || !r.is_super);
    PHA.formModal({ title: u ? `Edit ${u.full_name}` : 'New user', values: u || {}, fields: [
      { name: 'full_name', label: 'Full name', required: true }, { name: 'username', label: 'Username', required: !u, attrs: u ? { disabled: true } : {} },
      { name: 'email', label: 'Email', type: 'email' }, { name: 'phone', label: 'Phone' }, { name: 'job_title', label: 'Job title' },
      { name: 'role_id', label: 'Role', type: 'select', options: assignable.map(r => ({ value: r.id, label: r.name })), required: true, attrs: u && u.id === me().id ? { disabled: true } : {}, help: u && u.id === me().id ? 'You cannot change your own role.' : 'Changing a role signs the user out so new rights apply immediately.' },
      { name: 'approval_limit', label: 'Personal approval limit (GHS)', type: 'money', help: 'Leave blank to use the role default. Transactions above the limit need a higher approver.' }],
    intro: !u ? h('p', { class: 'notice mb' }, 'A temporary password is generated. The user must change it the first time they sign in.') : null,
    submit: async (v) => {
      if (u) { const body = { full_name: v.full_name, email: v.email, phone: v.phone, job_title: v.job_title, approval_limit: v.approval_limit }; if (u.id !== me().id) body.role_id = v.role_id; else if (!isSuper()) delete body.approval_limit; await PHA.put(`/api/users/${u.id}`, body); PHA.toast('User updated'); done(); }
      else { const r = await PHA.post('/api/users', v); done(); showPassword('User created', v.full_name, r.temporary_password); }
    } });
  }

  function userPanel(u, roles, done) {
    const self = u.id === me().id; const edit = PHA.can('users', 'edit') && (isSuper() || !u.is_super);
    const act = (label, fn, cls = '') => h('button', { class: `btn small ${cls}`, disabled: !edit, onclick: async () => { try { await fn(); } catch (e) { PHA.toast(e.message, 'error'); } } }, label);
    const eff = u.effective;
    const m = PHA.modal({ title: u.full_name, size: 'wide', body: h('div', null,
      h('div', { class: 'grid g2' }, h('div', { class: 'kv' }, h('div', null, 'Username'), h('div', null, u.username), h('div', null, 'Email'), h('div', null, u.email || '—'), h('div', null, 'Role'), h('div', null, u.role), h('div', null, 'Status'), h('div', null, u.is_active ? (u.locked ? 'Locked (too many failed sign-ins)' : 'Active') : 'Deactivated'),
        h('div', null, 'Two-factor'), h('div', null, u.totp_enabled ? 'Enabled' : 'Not enabled'), h('div', null, 'Approval limit'), h('div', null, eff.isSuper ? 'Unlimited' : u.effective_approval_limit == null ? 'Cannot approve' : money(u.effective_approval_limit)), h('div', null, 'Last sign-in'), h('div', null, PHA.datetime(u.last_login)), h('div', null, 'Created'), h('div', null, PHA.datetime(u.created_at))),
        h('div', null, h('h3', null, 'Actions'), !edit ? h('p', { class: 'small muted' }, 'Only the Head Administrator can manage this account.') : null,
          h('div', { class: 'row', style: { gap: '6px' } },
            act('Edit details / role', () => { m.close(); userForm(u, roles, done); }),
            !self ? act(u.is_active ? 'Deactivate' : 'Activate', async () => { if (await PHA.confirm(u.is_active ? 'Deactivate user' : 'Activate user', u.is_active ? `${u.full_name} will be signed out immediately and will not be able to sign in.` : `Allow ${u.full_name} to sign in again?`, { danger: u.is_active })) { await PHA.post(`/api/users/${u.id}/status`, { active: !u.is_active }); PHA.toast('Status updated'); m.close(); done(); } }, u.is_active ? 'danger' : 'green') : null,
            !self ? act('Reset password', async () => { if (await PHA.confirm('Reset password', `Issue a new temporary password for ${u.full_name}? Their current sessions end.`)) { const r = await PHA.post(`/api/users/${u.id}/reset-password`); m.close(); showPassword('Password reset', u.full_name, r.temporary_password); done(); } }) : null,
            u.locked ? act('Unlock', async () => { await PHA.post(`/api/users/${u.id}/unlock`); PHA.toast('Account unlocked'); m.close(); done(); }) : null,
            u.totp_enabled && !self ? act('Remove 2FA', async () => { if (await PHA.confirm('Remove two-factor authentication', `${u.full_name} will be able to sign in with a password only until they enable 2FA again.`, { danger: true })) { await PHA.post(`/api/users/${u.id}/reset-2fa`); PHA.toast('2FA removed'); m.close(); done(); } }) : null,
            !self ? act('Sign out everywhere', async () => { await PHA.post(`/api/users/${u.id}/revoke-sessions`); PHA.toast('Sessions revoked'); }) : null,
            !self && !u.is_super ? act('Individual permissions', () => { m.close(); overridesForm(u, done); }) : null,
            PHA.can('audit', 'view') ? h('button', { class: 'btn small', onclick: () => { m.close(); activity(u); } }, 'Activity log') : null))),
      h('h3', { class: 'mt' }, 'Effective access'),
      eff.isSuper ? h('p', null, 'Full access to every module and all confidential information.') : h('div', { class: 'table-wrap' }, h('table', { class: 'matrix' }, h('thead', null, h('tr', null, h('th', null, 'Module'), L().actions.map(a => h('th', null, PHA.label(a))))),
        h('tbody', null, Object.entries(L().modules).filter(([k]) => (eff.perms[k] || []).length).map(([k, label]) => h('tr', null, h('td', null, label), L().actions.map(a => h('td', null, (eff.perms[k] || []).includes(a) ? '✓' : '·'))))))),
      !eff.isSuper ? h('p', { class: 'small mt' }, h('strong', null, 'Confidential: '), eff.scopes.length ? eff.scopes.map(s => L().scopes[s]).join(', ') : 'none') : null),
    actions: [{ label: 'Close' }] });
  }

  function overridesForm(u, done) {
    const cur = Object.fromEntries(u.overrides.map(o => [`${o.kind}:${o.key}`, o.effect]));
    const sel = (kind, key) => h('select', { 'data-kind': kind, 'data-key': key, style: { padding: '2px', fontSize: '12px' } }, ['', 'allow', 'deny'].map(v => h('option', { value: v, selected: (cur[`${kind}:${key}`] || '') === v }, v ? PHA.label(v) : 'Role')));
    const tbl = h('table', { class: 'matrix' }, h('thead', null, h('tr', null, h('th', null, 'Module'), L().actions.map(a => h('th', null, PHA.label(a))))),
      h('tbody', null, Object.entries(L().modules).map(([m, label]) => h('tr', null, h('td', null, label), L().actions.map(a => h('td', null, sel('perm', `${m}.${a}`)))))));
    const sc = h('div', { class: 'kv' }, Object.entries(L().scopes).map(([s, label]) => [h('div', null, label), h('div', null, sel('scope', s))]));
    const wrap = h('div', null, h('p', { class: 'notice mb' }, `Exceptions to ${u.full_name}'s role (${u.role}). "Role" means the role decides; "Deny" always wins. You can only allow what you hold yourself.`), h('div', { class: 'table-wrap' }, tbl), h('h3', { class: 'mt' }, 'Confidential information'), sc);
    PHA.modal({ title: `Individual permissions – ${u.full_name}`, size: 'wide', body: wrap, actions: [{ label: 'Cancel' }, { label: 'Save permissions', class: 'primary', onClick: async () => {
      const overrides = [...wrap.querySelectorAll('select')].filter(s => s.value).map(s => ({ kind: s.dataset.kind, key: s.dataset.key, effect: s.value }));
      await PHA.put(`/api/users/${u.id}/overrides`, { overrides }); PHA.toast('Permissions saved'); done(); } }] });
  }

  async function activity(u) {
    const d = await PHA.get(`/api/users/${u.id}/activity`);
    PHA.modal({ title: `Activity – ${u.full_name}`, size: 'wide', body: h('div', null, h('h3', null, 'Actions'), PHA.table([{ key: 'ts', label: 'Time', render: r => PHA.datetime(r.ts) }, { key: 'action', label: 'Action' }, { key: 'summary', label: 'Summary' }, { key: 'ip', label: 'IP' }], d.actions, { exportModule: 'audit', title: `Activity ${u.username}`, pageSize: 15 }),
      h('h3', { class: 'mt' }, 'Sign-ins'), loginTable(d.logins)), actions: [{ label: 'Close' }] });
  }

  function roleForm(r, done) {
    const ro = r && (r.is_super || !PHA.can('users', 'edit'));
    const f = PHA.form([{ name: 'name', label: 'Role name', required: true }, { name: 'default_approval_limit', label: 'Default approval limit (GHS)', type: 'money', help: 'Blank = cannot approve transactions' }, { name: 'description', label: 'Description', type: 'textarea', full: true, rows: 2 }], r || {});
    if (ro) f.el.querySelectorAll('input,textarea').forEach(i => { i.disabled = true; });
    const mx = matrix(r ? r.permissions : { dashboard: ['view'] }, r ? r.scopes : [], { disabled: ro });
    PHA.modal({ title: r ? `Role: ${r.name}` : 'New custom role', size: 'wide', body: h('div', null, r && r.is_super ? h('p', { class: 'notice mb' }, 'The Head Administrator role always has unrestricted access and cannot be changed.') : null, f.el, h('h3', { class: 'mt' }, 'Module permissions'), mx.el),
      actions: ro ? [{ label: 'Close' }] : [{ label: 'Cancel' }, { label: 'Save role', class: 'primary', onClick: async () => { const v = f.validate(); const body = { ...v, ...mx.value() }; if (r) await PHA.put(`/api/roles/${r.id}`, body); else await PHA.post('/api/roles', body); PHA.toast('Role saved'); done(); } }] });
  }

  // ======================= AUDIT TRAIL =======================
  PHA.pages.audit = async (root, [tab = 'log']) => {
    const go = (t) => { location.hash = `#/audit/${t}`; };
    root.replaceChildren(PHA.pageHead('Audit Trail', 'A permanent, tamper-evident record of every action. Entries cannot be edited or deleted by anyone, including the Head Administrator.'),
      PHA.tabs([{ id: 'log', label: 'Activity log' }, { id: 'logins', label: 'Sign-in history' }], tab, go), h('div', { id: 'tab' }));
    const body = root.querySelector('#tab');
    if (tab === 'logins') { body.replaceChildren(PHA.card(null, loginTable(await PHA.get('/api/login-history')))); return; }
    const f = PHA.form([{ name: 'from', label: 'From', type: 'date', value: PHA.addDays(PHA.today(), -30) }, { name: 'to', label: 'To', type: 'date', value: PHA.today() }, { name: 'user_id', label: 'User', type: 'select', options: PHA.opts.list('users', 'full_name'), placeholder: 'All users' }, { name: 'action', label: 'Action contains', placeholder: 'e.g. approve, user., reverse' }, { name: 'search', label: 'Search', placeholder: 'Summary or reference' }]);
    f.el.className = 'filters';
    const out = h('div');
    const load = async () => { out.replaceChildren(PHA.loading()); const d = await PHA.get('/api/audit' + PHA.qs(f.values()));
      out.replaceChildren(h('div', { class: `notice mb ${d.integrity.ok ? 'good' : 'bad'}` }, d.integrity.ok ? `Integrity verified ✓ — all ${PHA.num(d.integrity.total)} audit records are intact and in sequence.` : `Integrity check FAILED at record #${d.integrity.brokenAt}. The audit log has been altered outside the application.`),
        PHA.table([{ key: 'id', label: '#', type: 'number' }, { key: 'ts', label: 'Time', render: r => PHA.datetime(r.ts) }, { key: 'username', label: 'User' }, { key: 'action', label: 'Action', render: r => h('code', null, r.action) }, { key: 'entity', label: 'Record', value: r => r.entity ? `${r.entity}${r.entity_id ? ' #' + r.entity_id : ''}` : '' }, { key: 'summary', label: 'Summary' }, { key: 'ip', label: 'IP' },
          { key: 'chg', label: '', sortable: false, noExport: true, render: r => r.before_json || r.after_json ? h('button', { class: 'btn small', onclick: (e) => { e.stopPropagation(); detail(r); } }, 'Changes') : '' }], d.rows, { exportModule: 'audit', title: 'Audit trail', subtitle: `${f.values().from} to ${f.values().to}` })); };
    const detail = (r) => { const pre = (j) => h('pre', { style: { whiteSpace: 'pre-wrap', fontSize: '12px', background: 'var(--soft)', padding: '8px', borderRadius: '6px', maxHeight: '50vh', overflow: 'auto' } }, j ? JSON.stringify(JSON.parse(j), null, 2) : '—');
      PHA.modal({ title: `Audit #${r.id} – ${r.action}`, size: 'wide', body: h('div', null, h('p', null, r.summary), h('div', { class: 'grid g2' }, h('div', null, h('h3', null, 'Before'), pre(r.before_json)), h('div', null, h('h3', null, 'After'), pre(r.after_json))), h('p', { class: 'small muted' }, `Hash ${r.hash.slice(0, 24)}… (previous ${r.prev_hash.slice(0, 12)}…)`)), actions: [{ label: 'Close' }] }); };
    body.replaceChildren(h('div', { class: 'card mb' }, f.el, h('button', { class: 'btn primary', onclick: load }, 'Apply')), out);
    await load();
  };

  // ======================= SETTINGS =======================
  PHA.pages.settings = async (root, [tab = 'company']) => {
    const go = (t) => { location.hash = `#/settings/${t}`; };
    const tabs = [{ id: 'company', label: 'Company' }, { id: 'security', label: 'Security' }, { id: 'approvals', label: 'Approval workflow' }, { id: 'tax', label: 'Taxes & currencies' }, { id: 'periods', label: 'Financial years & periods' }, { id: 'departments', label: 'Departments & channels' },
      { id: 'backup', label: 'Backup & recovery', show: PHA.can('backup', 'view') }, { id: 'demo', label: 'Demo data', show: isSuper() }];
    root.replaceChildren(PHA.pageHead('System Settings', 'Company profile, security policy, approval rules, tax rates, accounting periods and data protection.'), PHA.tabs(tabs, tab, go), h('div', { id: 'tab' }));
    const body = root.querySelector('#tab');
    const reload = () => PHA.pages.settings(root, [tab]);
    const canEdit = PHA.can('settings', 'edit');
    const settingsCard = async (title, fields, intro) => {
      const s = await PHA.get('/api/settings');
      const f = PHA.form(fields, Object.fromEntries(fields.map(x => [x.name, s[x.name]])));
      if (!canEdit) f.el.querySelectorAll('input,select,textarea').forEach(i => { i.disabled = true; });
      body.replaceChildren(PHA.card(title, intro || null, f.el, canEdit ? h('div', { class: 'mt' }, h('button', { class: 'btn primary', onclick: async () => { try { await PHA.put('/api/settings', f.validate()); PHA.toast('Settings saved'); } catch (e) { PHA.toast(e.message, 'error'); } } }, 'Save')) : null));
    };
    if (tab === 'company') return settingsCard('Company profile', [{ name: 'company.name', label: 'Company name', required: true, full: true }, { name: 'company.address', label: 'Address', type: 'textarea', full: true }, { name: 'company.tin', label: 'Taxpayer Identification Number (TIN)' }, { name: 'company.phone', label: 'Phone' }, { name: 'company.email', label: 'Email' },
      { name: 'company.fiscal_year_start_month', label: 'Financial year starts in', type: 'select', placeholder: false, options: Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: new Date(2000, i, 1).toLocaleDateString('en-GB', { month: 'long' }) })) }, { name: 'pettycash.float', label: 'Petty cash imprest float (GHS)', type: 'money' }]);
    if (tab === 'security') return settingsCard('Security policy', [{ name: 'security.session_idle_minutes', label: 'Sign out after inactivity (minutes)', type: 'number', min: 1 }, { name: 'security.session_absolute_hours', label: 'Maximum session length (hours)', type: 'number', min: 1 },
      { name: 'security.max_failed_logins', label: 'Failed sign-ins before lockout', type: 'number', min: 1 }, { name: 'security.lockout_minutes', label: 'Lockout duration (minutes)', type: 'number', min: 1 }, { name: 'security.password_min_length', label: 'Minimum password length', type: 'number', min: 8 }],
      h('p', { class: 'notice mb' }, 'Passwords are stored as salted scrypt hashes. Sessions use secure, HttpOnly cookies. Each user can turn on two-factor authentication from My Profile.'));
    if (tab === 'approvals') {
      const s = await PHA.get('/api/settings'); const rules = s['approval.rules'] || {};
      const boxes = Object.fromEntries(['sales', 'receivables', 'expenses', 'payables', 'pettycash', 'banking', 'journal', 'inventory', 'royalties'].map(m => [m, h('input', { type: 'checkbox', checked: !!rules[m], disabled: !canEdit })]));
      const self = h('input', { type: 'checkbox', checked: !!s['approval.allow_self_approval'], disabled: !canEdit });
      const second = h('input', { type: 'number', step: '0.01', value: s['approval.second_approval_above'] ?? '', disabled: !canEdit });
      body.replaceChildren(PHA.card('Approval workflow', h('p', { class: 'muted' }, 'When a module requires approval, its transactions are saved as "pending" and reach the ledger only after someone with enough authority approves them. Each approver can only approve up to their approval limit.'),
        h('div', { class: 'grid g3 mt' }, Object.entries(boxes).map(([m, cb]) => h('label', { class: 'check' }, cb, `${L().modules[m]} require approval`))),
        h('div', { class: 'form mt' }, h('div', { class: 'field full' }, h('label', { class: 'check' }, self, 'Allow users to approve their own transactions (not recommended – breaks segregation of duties)')),
          h('div', { class: 'field' }, h('label', null, 'Second approval required above (GHS)'), second, h('div', { class: 'help' }, 'Transactions above this amount need a second, different approver. Blank = never.'))),
        canEdit ? h('button', { class: 'btn primary mt', onclick: async () => { await PHA.put('/api/settings', { 'approval.rules': Object.fromEntries(Object.entries(boxes).map(([m, cb]) => [m, cb.checked])), 'approval.allow_self_approval': self.checked, 'approval.second_approval_above': second.value }); PHA.toast('Approval rules saved'); } }, 'Save') : null));
      return;
    }
    if (tab === 'tax') {
      const [taxes, cur] = await Promise.all([PHA.get('/api/tax-rates'), PHA.get('/api/currencies')]);
      const taxForm = (t) => PHA.formModal({ title: t ? `Edit ${t.code}` : 'New tax rate', values: t ? { ...t, is_active: !!t.is_active } : { is_active: true }, fields: [{ name: 'code', label: 'Code', required: true }, { name: 'name', label: 'Name', required: true }, { name: 'rate', label: 'Rate %', type: 'number', step: '0.01', required: true },
        { name: 'kind', label: 'Kind', type: 'select', options: PHA.opts.plain(['output', 'input', 'withholding', 'levy']), required: true }, { name: 'account_id', label: 'Ledger account', type: 'select', options: PHA.opts.accounts(a => ['asset', 'liability'].includes(a.type)), required: true }, { name: 'is_active', label: 'Active', type: 'checkbox' }, { name: 'notes', label: 'Notes', type: 'textarea', full: true }],
        submit: async (v) => { await PHA.post('/api/tax-rates', { ...v, id: t && t.id }); PHA.toast('Tax rate saved'); await PHA.reloadLookups(); reload(); } });
      const curForm = (c) => PHA.formModal({ title: c ? `Edit ${c.code}` : 'Add currency', values: c ? { ...c, is_active: !!c.is_active } : { is_active: true }, fields: [{ name: 'code', label: 'ISO code', required: true, attrs: c ? { readonly: true } : {} }, { name: 'name', label: 'Name', required: true }, { name: 'symbol', label: 'Symbol', required: true }, { name: 'rate_to_base', label: 'GHS per 1 unit', type: 'number', step: '0.000001', required: true }, { name: 'is_active', label: 'Active', type: 'checkbox' }],
        submit: async (v) => { await PHA.post('/api/currencies', v); PHA.toast('Currency saved'); await PHA.reloadLookups(); reload(); } });
      body.replaceChildren(h('div', { class: 'notice mb' }, 'Ghana tax rates are pre-configured as a starting point. Rates and levies change through Finance Acts — confirm every rate with the Ghana Revenue Authority (GRA) or your tax adviser before relying on it.'),
        h('div', { class: 'card mb' }, h('div', { class: 'card-head' }, h('h2', null, 'Tax rates'), h('span', { class: 'spacer' }), canEdit ? h('button', { class: 'btn small green', onclick: () => taxForm(null) }, '+ Tax rate') : null),
          PHA.table([{ key: 'code', label: 'Code' }, { key: 'name', label: 'Name' }, { key: 'rate', label: 'Rate %', type: 'number' }, { key: 'kind', label: 'Kind', type: 'badge' }, { key: 'account', label: 'Account', value: t => { const a = L().accounts.find(x => x.id === t.account_id); return a ? `${a.code} ${a.name}` : ''; } }, { key: 'is_active', label: 'Status', render: t => PHA.badge(t.is_active ? 'active' : 'inactive') }, { key: 'notes', label: 'Notes' },
            { key: 'act', label: '', noExport: true, sortable: false, render: t => canEdit ? h('button', { class: 'btn small', onclick: () => taxForm(t) }, 'Edit') : '' }], taxes, { exportModule: 'settings', title: 'Tax rates', paginate: false })),
        h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Currencies'), h('span', { class: 'spacer' }), canEdit ? h('button', { class: 'btn small green', onclick: () => curForm(null) }, '+ Currency') : null),
          h('p', { class: 'small muted' }, 'GHS is the base currency. Foreign-currency invoices are converted to GHS at the rate on the document; ledger and reports are always in GHS.'),
          PHA.table([{ key: 'code', label: 'Code', render: c => h('span', null, c.code, c.is_base ? [' ', PHA.badge('base', 'green')] : null) }, { key: 'name', label: 'Name' }, { key: 'symbol', label: 'Symbol' }, { key: 'rate_to_base', label: 'GHS per unit', render: c => Number(c.rate_to_base).toFixed(4) }, { key: 'is_active', label: 'Status', render: c => PHA.badge(c.is_active ? 'active' : 'inactive') },
            { key: 'act', label: '', noExport: true, sortable: false, render: c => canEdit && !c.is_base ? h('button', { class: 'btn small', onclick: () => curForm(c) }, 'Edit') : '' }], cur, { exportModule: 'settings', title: 'Currencies', paginate: false, search: false })));
      return;
    }
    if (tab === 'departments') {
      const [deps, s] = await Promise.all([PHA.get('/api/departments'), PHA.get('/api/settings')]);
      const ch = h('textarea', { rows: 7, disabled: !canEdit }, (s['sales.channels'] || []).join('\n'));
      body.replaceChildren(h('div', { class: 'grid g2' },
        h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Departments / cost centres'), h('span', { class: 'spacer' }), canEdit ? h('button', { class: 'btn small green', onclick: () => PHA.formModal({ title: 'New department', fields: [{ name: 'name', label: 'Name', required: true }], submit: async (v) => { await PHA.post('/api/departments', v); await PHA.reloadLookups(); reload(); } }) }, '+ Department') : null),
          PHA.table([{ key: 'name', label: 'Name' }, { key: 'is_active', label: 'Status', render: d => PHA.badge(d.is_active ? 'active' : 'inactive') }, { key: 'act', label: '', noExport: true, sortable: false, render: d => canEdit ? h('button', { class: 'btn small', onclick: async () => { await PHA.post('/api/departments', { id: d.id, name: d.name, is_active: !d.is_active }); await PHA.reloadLookups(); reload(); } }, d.is_active ? 'Deactivate' : 'Activate') : '' }], deps, { noTools: true, paginate: false })),
        h('div', { class: 'card' }, h('h2', null, 'Sales channels'), h('p', { class: 'small muted' }, 'One per line. Used on invoices and in channel reports.'), ch, canEdit ? h('button', { class: 'btn primary mt', onclick: async () => { const list = ch.value.split('\n').map(x => x.trim()).filter(Boolean); if (!list.length) return PHA.toast('Add at least one channel', 'warn'); await PHA.put('/api/settings', { 'sales.channels': list }); await PHA.reloadLookups(); PHA.toast('Channels saved'); } }, 'Save channels') : null)));
      return;
    }
    if (tab === 'periods') {
      const fys = await PHA.get('/api/fiscal-years');
      const canClose = PHA.can('settings', 'approve');
      body.replaceChildren(h('p', { class: 'notice mb' }, 'Closing a month locks it: nothing can be posted to a closed period. Year-end closing transfers the year\'s profit or loss to Retained Earnings and opens the next year automatically. Only the Head Administrator can reopen.'),
        canEdit ? h('div', { class: 'mb' }, h('button', { class: 'btn', onclick: () => PHA.formModal({ title: 'Create financial year', fields: [{ name: 'start_date', label: 'First day', type: 'date', required: true, help: 'Must be the first day of a month. Twelve monthly periods are created.' }], submit: async (v) => { await PHA.post('/api/fiscal-years', v); PHA.toast('Financial year created'); await PHA.reloadLookups(); reload(); } }) }, '+ Financial year')) : null,
        ...fys.map(fy => h('div', { class: 'card mb' }, h('div', { class: 'card-head' }, h('h2', null, fy.name), h('span', { class: 'muted small' }, `${PHA.date(fy.start_date)} – ${PHA.date(fy.end_date)}`), PHA.badge(fy.status, fy.status === 'closed' ? 'grey' : 'green'), h('span', { class: 'spacer' }),
          isSuper() && fy.status !== 'closed' ? h('button', { class: 'btn small danger', onclick: async () => { if (await PHA.confirm('Close financial year', `Close ${fy.name}? All its periods will be locked and the net result posted to Retained Earnings. All transactions in the year must be approved first.`, { danger: true, okLabel: 'Close year' })) { await PHA.post(`/api/fiscal-years/${fy.id}/close`); PHA.toast(`${fy.name} closed`); await PHA.reloadLookups(); reload(); } } }, 'Year-end close') : null,
          isSuper() && fy.status === 'closed' ? h('button', { class: 'btn small', onclick: async () => { if (await PHA.confirm('Reopen financial year', `Reopen ${fy.name}? The closing entry is reversed so corrections can be made.`, { danger: true, okLabel: 'Reopen' })) { await PHA.post(`/api/fiscal-years/${fy.id}/reopen`); PHA.toast(`${fy.name} reopened`); reload(); } } }, 'Reopen year') : null),
          h('div', { class: 'grid', style: { gridTemplateColumns: 'repeat(auto-fill,minmax(150px,1fr))', gap: '8px' } }, fy.periods.map(p => h('div', { style: { border: '1px solid var(--line)', borderRadius: '8px', padding: '8px' } }, h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('strong', null, p.name), PHA.badge(p.status, p.status === 'closed' ? 'grey' : 'green')),
            p.status === 'open' && canClose && fy.status !== 'closed' ? h('button', { class: 'btn small mt', onclick: async () => { if (await PHA.confirm('Close period', `Lock ${p.name}? No further postings will be allowed.`)) { try { await PHA.post(`/api/periods/${p.id}/close`); PHA.toast(`${p.name} closed`); reload(); } catch (e) { PHA.toast(e.message, 'error'); } } } }, 'Close') : null,
            p.status === 'closed' && isSuper() && fy.status !== 'closed' ? h('button', { class: 'btn small mt', onclick: async () => { await PHA.post(`/api/periods/${p.id}/reopen`); PHA.toast(`${p.name} reopened`); reload(); } }, 'Reopen') : null))))));
      return;
    }
    if (tab === 'backup') {
      const list = await PHA.get('/api/backups');
      body.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Backups'), h('span', { class: 'spacer' }), PHA.can('backup', 'create') ? h('button', { class: 'btn green', onclick: async () => { const r = await PHA.post('/api/backups'); PHA.toast(`Backup ${r.name} created`); reload(); } }, 'Back up now') : null),
        h('p', { class: 'small muted' }, 'An automatic backup is taken every day (the last 30 are kept), plus before every restore or demo-data removal. Each file carries a SHA-256 checksum that is verified before restoring. Download backups regularly and keep a copy off this computer.'),
        PHA.table([{ key: 'name', label: 'File' }, { key: 'created', label: 'Created', render: b => PHA.datetime(b.created) }, { key: 'size', label: 'Size', render: b => `${(b.size / 1048576).toFixed(2)} MB` },
          { key: 'act', label: '', sortable: false, noExport: true, render: b => h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, PHA.can('backup', 'export') ? h('button', { class: 'btn small', onclick: () => PHA.download('GET', `/api/backups/${encodeURIComponent(b.name)}/download`) }, 'Download') : null,
            isSuper() ? h('button', { class: 'btn small danger', onclick: async () => { const pw = await PHA.confirm('Restore backup', `Replace ALL current data with ${b.name}? A safety backup of the current data is taken first. Everyone else will need to sign in again.`, { danger: true, okLabel: 'Restore', input: { label: 'Your password', type: 'password' } }); if (!pw) return; const r = await PHA.post(`/api/backups/${encodeURIComponent(b.name)}/restore`, { password: pw }); PHA.toast(`Restored. Safety copy: ${r.safety_backup}`); setTimeout(() => location.reload(), 1200); } }, 'Restore') : null) }],
        list, { noTools: true, empty: 'No backups yet.' })));
      return;
    }
    if (tab === 'demo') {
      const demo = PHA.state.me.demo;
      body.replaceChildren(PHA.card('Demonstration data', demo
        ? [h('p', null, 'The system currently contains fictional demonstration records (marked DEMO). Remove them before entering your company\'s real transactions. Your chart of accounts, settings, users and roles are kept; demo customers, suppliers, authors and titles are removed unless real transactions already use them.'),
          h('p', { class: 'small muted' }, 'A full backup is taken automatically first, so this can be undone by restoring it.'),
          h('button', { class: 'btn danger', onclick: async () => { const pw = await PHA.confirm('Remove all demo data', 'Permanently remove every demonstration transaction and record?', { danger: true, okLabel: 'Remove demo data', input: { label: 'Your password', type: 'password' } }); if (!pw) return; await PHA.post('/api/demo/clear', { password: pw }); PHA.toast('Demo data removed'); setTimeout(() => location.reload(), 1000); } }, 'Remove all demo data')]
        : h('p', null, 'No demonstration data is loaded. All records are live company data.')));
    }
  };
})();
