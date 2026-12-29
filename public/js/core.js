'use strict';
// Core client library: API access, formatting, DOM helpers, modals, forms, tables, routing.
const PHA = window.PHA = { pages: {}, state: { me: null, lookups: null } };

// ---------- DOM helpers ----------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v; // only used with trusted, static markup
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const k of kids.flat(Infinity)) { if (k === null || k === undefined || k === false) continue; el.append(k instanceof Node ? k : document.createTextNode(String(k))); }
  return el;
}
PHA.h = h;
const $ = (sel, root = document) => root.querySelector(sel);

// ---------- Formatting ----------
const nf = new Intl.NumberFormat('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
PHA.money = (v, { symbol = true, blankZero = false } = {}) => {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v); if (blankZero && n === 0) return '';
  const s = nf.format(Math.abs(n));
  return (n < 0 ? '(' : '') + (symbol ? 'GH₵ ' : '') + s + (n < 0 ? ')' : '');
};
PHA.num = (v) => v === null || v === undefined ? '—' : Number(v).toLocaleString('en-GH');
PHA.pct = (v) => v === null || v === undefined || isNaN(v) ? '—' : `${Number(v).toFixed(1)}%`;
PHA.date = (d) => { if (!d) return '—'; const x = new Date(String(d).length <= 10 ? d + 'T00:00:00' : d); return isNaN(x) ? d : x.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }); };
PHA.datetime = (d) => { if (!d) return '—'; const x = new Date(d.includes('T') || d.includes('Z') ? d : d.replace(' ', 'T') + 'Z'); return isNaN(x) ? d : x.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); };
PHA.today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
PHA.addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
PHA.yearStart = () => PHA.today().slice(0, 4) + '-01-01';
PHA.label = (s) => String(s || '').replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase());
PHA.badge = (s, cls) => h('span', { class: `badge ${cls || String(s).toLowerCase()}` }, PHA.label(s));
PHA.demoTag = (row) => row && row.is_demo ? h('span', { class: 'badge demo', title: 'Demonstration record' }, 'DEMO') : null;
PHA.uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());

// ---------- API ----------
PHA.api = async (method, path, body) => {
  const opts = { method, headers: { 'X-PHA-Request': '1' }, credentials: 'same-origin' };
  if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const res = await fetch(path, opts);
  PHA.lastActivity = Date.now();
  const ct = res.headers.get('content-type') || '';
  if (!res.ok) {
    let err = { error: `Request failed (${res.status})` };
    if (ct.includes('json')) err = await res.json();
    if (res.status === 401 && err.code === 'AUTH' && !path.startsWith('/api/auth/login')) { PHA.state.me = null; if (!location.hash.startsWith('#/login')) { PHA.toast(err.error, 'warn'); location.hash = '#/login'; } }
    if (res.status === 403 && err.code === 'PWCHANGE') { location.hash = '#/change-password'; }
    const e = new Error(err.error || 'Request failed'); e.status = res.status; e.details = err.details; throw e;
  }
  if (ct.includes('json')) return res.json();
  return res.blob().then(b => ({ blob: b, name: (res.headers.get('content-disposition') || '').match(/filename="([^"]+)"/)?.[1] || 'download' }));
};
PHA.get = (p) => PHA.api('GET', p); PHA.post = (p, b = {}) => PHA.api('POST', p, b); PHA.put = (p, b = {}) => PHA.api('PUT', p, b); PHA.del = (p) => PHA.api('DELETE', p);
PHA.qs = (o) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o || {})) if (v !== '' && v !== null && v !== undefined) p.set(k, v); const s = p.toString(); return s ? '?' + s : ''; };
PHA.download = async (method, path, body) => {
  try {
    const r = await PHA.api(method, path, body);
    const url = URL.createObjectURL(r.blob);
    const a = h('a', { href: url, download: r.name }); document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    PHA.toast(`Downloaded ${r.name}`);
  } catch (e) { PHA.toast(e.message, 'error'); }
};

// ---------- Permissions (UI only – the server enforces everything) ----------
PHA.can = (module, action = 'view') => { const p = PHA.state.me && PHA.state.me.user.permissions; return !!(p && (p.isSuper || (p.perms[module] || []).includes(action))); };
PHA.scope = (s) => { const p = PHA.state.me && PHA.state.me.user.permissions; return !!(p && (p.isSuper || p.scopes.includes(s))); };

// ---------- Toasts ----------
PHA.toast = (msg, type = 'ok') => {
  const t = h('div', { class: `toast ${type}`, role: type === 'error' ? 'alert' : 'status' }, msg);
  $('#toasts').append(t); setTimeout(() => t.remove(), type === 'error' ? 7000 : 4000);
};

// ---------- Modal ----------
PHA.modal = ({ title, body, actions = [], size = '', onClose } = {}) => {
  const root = $('#modal-root');
  const close = () => { bd.remove(); document.removeEventListener('keydown', esc); if (!root.children.length) $('#app').classList.remove('modal-open'); onClose && onClose(); };
  const esc = (e) => { if (e.key === 'Escape') close(); };
  const foot = h('div', { class: 'modal-foot' }, actions.map(a => h('button', { class: `btn ${a.class || ''}`, type: 'button', onclick: async (e) => { if (a.onClick) { const btn = e.currentTarget; btn.disabled = true; try { const r = await a.onClick(close); if (r !== false && a.close !== false) close(); } catch (err) { PHA.toast(err.message, 'error'); } finally { btn.disabled = false; } } else close(); } }, a.label)));
  const bd = h('div', { class: 'modal-backdrop', onmousedown: (e) => { if (e.target === bd) close(); } },
    h('div', { class: `modal ${size}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'modal-head' }, h('h2', null, title), h('button', { class: 'x', type: 'button', 'aria-label': 'Close', onclick: close }, '×')),
      h('div', { class: 'modal-body' }, body), actions.length ? foot : null));
  root.append(bd); $('#app').classList.add('modal-open'); document.addEventListener('keydown', esc);
  const first = bd.querySelector('input,select,textarea'); if (first) setTimeout(() => first.focus(), 30);
  return { close, el: bd };
};
PHA.confirm = (title, message, { okLabel = 'Confirm', danger = false, input = null } = {}) => new Promise((resolve) => {
  let val = null; const inp = input ? h(input.type === 'textarea' ? 'textarea' : 'input', { type: input.type || 'text', placeholder: input.placeholder || '', required: true }) : null;
  PHA.modal({ title, size: 'narrow', body: h('div', null, h('p', null, message), inp ? h('div', { class: 'field' }, h('label', null, input.label), inp) : null), onClose: () => resolve(val),
    actions: [{ label: 'Cancel' }, { label: okLabel, class: danger ? 'danger' : 'primary', onClick: () => { if (inp && !inp.value.trim()) { PHA.toast(`${input.label} is required`, 'warn'); return false; } val = inp ? inp.value : true; } }] });
});

// ---------- Forms ----------
// fields: [{name,label,type,options:[{value,label}]|fn,required,help,full,value,step,min,attrs,show(values)}]
PHA.form = (fields, values = {}) => {
  const inputs = {};
  const wrap = h('div', { class: 'form' });
  const refresh = () => { const v = get(); for (const f of fields) if (f.show) inputs[f.name].closest('.field').classList.toggle('hidden', !f.show(v)); };
  for (const f of fields) {
    if (f.type === 'heading') { wrap.append(h('h3', { class: 'full', style: { marginTop: '6px' } }, f.label)); continue; }
    let el; const v = values[f.name] !== undefined ? values[f.name] : f.value;
    if (f.type === 'select') {
      const opts = typeof f.options === 'function' ? f.options() : f.options || [];
      el = h('select', { name: f.name, required: f.required }, f.placeholder !== false ? h('option', { value: '' }, f.placeholder || '— Select —') : null, opts.map(o => h('option', { value: o.value, selected: String(o.value) === String(v ?? '') }, o.label)));
    } else if (f.type === 'textarea') el = h('textarea', { name: f.name, required: f.required, rows: f.rows || 3 }, v ?? '');
    else if (f.type === 'checkbox') el = h('input', { type: 'checkbox', name: f.name, checked: !!v });
    else if (f.type === 'file') el = h('input', { type: 'file', name: f.name, accept: f.accept || '.pdf,.png,.jpg,.jpeg,.webp' });
    else el = h('input', { name: f.name, type: f.type === 'money' ? 'number' : (f.type || 'text'), step: f.type === 'money' ? '0.01' : f.step, min: f.min, required: f.required, value: v ?? '', placeholder: f.placeholder || '', autocomplete: f.autocomplete || 'off', ...(f.attrs || {}) });
    el.addEventListener('change', () => { refresh(); f.onChange && f.onChange(el.value, api); });
    inputs[f.name] = el;
    const field = f.type === 'checkbox'
      ? h('div', { class: `field ${f.full ? 'full' : ''}` }, h('label', { class: 'check' }, el, f.label), f.help ? h('div', { class: 'help' }, f.help) : null)
      : h('div', { class: `field ${f.full ? 'full' : ''}` }, h('label', null, f.label, f.required ? h('span', { class: 'req' }, ' *') : null), el, f.help ? h('div', { class: 'help' }, f.help) : null);
    wrap.append(field);
  }
  const get = () => { const o = {}; for (const f of fields) { const el = inputs[f.name]; if (!el) continue; o[f.name] = f.type === 'checkbox' ? el.checked : f.type === 'file' ? el.files[0] : el.value; } return o; };
  const api = { el: wrap, inputs, values: get, set: (k, v) => { inputs[k].value = v; refresh(); },
    validate: () => { for (const f of fields) { const el = inputs[f.name]; if (!el || el.closest('.hidden')) continue; if (f.required && f.type !== 'checkbox' && !String(el.value).trim()) { el.focus(); throw new Error(`${f.label} is required`); } } return get(); } };
  setTimeout(refresh); return api;
};
// Reads a file input into an uploaded attachment id.
PHA.upload = async (file, module) => {
  if (!file) return null;
  if (file.size > 5 * 1024 * 1024) throw new Error('Attachment must be 5 MB or smaller');
  const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(file); });
  const mime = file.type || (file.name.endsWith('.pdf') ? 'application/pdf' : '');
  return (await PHA.post('/api/attachments', { name: file.name, mime, data, module })).id;
};
PHA.formModal = ({ title, fields, values, submit, submitLabel = 'Save', size, intro }) => {
  const f = PHA.form(fields, values);
  PHA.modal({ title, size, body: h('div', null, intro || null, f.el), actions: [{ label: 'Cancel' }, { label: submitLabel, class: 'primary', onClick: async () => { const v = f.validate(); await submit(v, f); } }] });
  return f;
};

// ---------- Options helpers ----------
PHA.opts = {
  accounts: (filter = () => true) => PHA.state.lookups.accounts.filter(a => !a.is_header && a.is_active && filter(a)).map(a => ({ value: a.id, label: `${a.code} · ${a.name}` })),
  registers: (kinds) => PHA.state.lookups.registers.filter(r => r.is_active && (!kinds || kinds.includes(r.kind))).map(r => ({ value: r.id, label: r.name + (r.bank_name ? ` (${r.bank_name})` : '') })),
  list: (key, label = 'name') => (PHA.state.lookups[key] || []).map(x => ({ value: x.id, label: x[label] })),
  plain: (arr) => arr.map(x => ({ value: x, label: PHA.label(x) })),
  titles: () => PHA.state.lookups.titles.map(t => ({ value: t.id, label: `${t.title}${t.edition ? ' (' + t.edition + ' ed.)' : ''} — ${t.qty_on_hand} in stock` })),
  tax: (kind) => PHA.state.lookups.tax_rates.filter(t => t.kind === kind).map(t => ({ value: t.code, label: `${t.name} (${t.rate}%)` })),
};
PHA.reloadLookups = async () => { PHA.state.lookups = await PHA.get('/api/lookups'); };

// ---------- Data table ----------
// columns: [{key,label,type:'money'|'number'|'date'|'pct'|'badge', render(row), sortable, className, exportValue(row)}]
PHA.table = (columns, rows, opts = {}) => {
  const state = { q: '', sort: opts.sort || null, dir: opts.dir || 1, page: 0, size: opts.pageSize || 25 };
  const tbody = h('tbody'); const thead = h('thead');
  const wrap = h('div');
  const info = h('span');
  const search = opts.search !== false ? h('input', { type: 'search', placeholder: opts.searchPlaceholder || 'Search…', oninput: (e) => { state.q = e.target.value.toLowerCase(); state.page = 0; draw(); } }) : null;
  const tools = h('div', { class: 'table-tools' }, search, opts.tools || null, h('span', { class: 'spacer' }),
    opts.exportModule && PHA.can(opts.exportModule, 'export') ? ['csv', 'xlsx', 'pdf'].map(fmt => h('button', { class: 'btn small', type: 'button', onclick: () => exportRows(fmt) }, fmt.toUpperCase())) : null,
    opts.print !== false ? h('button', { class: 'btn small', type: 'button', onclick: () => window.print() }, 'Print') : null);
  const pager = h('div', { class: 'pager' });
  const cellValue = (c, r) => c.value ? c.value(r) : r[c.key];
  const filtered = () => {
    let list = rows;
    if (state.q) list = list.filter(r => columns.some(c => String(cellValue(c, r) ?? '').toLowerCase().includes(state.q)) || (opts.searchKeys || []).some(k => String(r[k] ?? '').toLowerCase().includes(state.q)));
    if (state.sort) { const c = columns.find(x => x.key === state.sort); list = [...list].sort((a, b) => { const x = cellValue(c, a), y = cellValue(c, b); return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''))) * state.dir; }); }
    return list;
  };
  const fmtCell = (c, r) => {
    if (c.render) return c.render(r);
    const v = r[c.key];
    if (c.type === 'money') return PHA.money(v, { symbol: false });
    if (c.type === 'number') return PHA.num(v);
    if (c.type === 'pct') return PHA.pct(v);
    if (c.type === 'date') return PHA.date(v);
    if (c.type === 'badge') return v ? PHA.badge(v) : '';
    return v ?? '';
  };
  function draw() {
    const list = filtered();
    thead.replaceChildren(h('tr', null, columns.map(c => h('th', { class: `${['money', 'number', 'pct'].includes(c.type) ? 'num' : ''} ${c.sortable !== false ? 'sortable' : ''}`, onclick: c.sortable !== false ? () => { state.dir = state.sort === c.key ? -state.dir : 1; state.sort = c.key; draw(); } : null }, c.label, state.sort === c.key ? (state.dir > 0 ? ' ▲' : ' ▼') : ''))));
    const start = state.page * state.size; const pageRows = opts.paginate === false ? list : list.slice(start, start + state.size);
    tbody.replaceChildren(...(pageRows.length ? pageRows.map(r => {
      const tr = h('tr', { class: `${r._type ? 'r-' + r._type : ''} ${opts.onRow ? 'clickable' : ''}`, onclick: opts.onRow ? (e) => { if (!e.target.closest('button,a,input')) opts.onRow(r); } : null },
        columns.map(c => { const v = fmtCell(c, r); return h('td', { class: `${['money', 'number', 'pct'].includes(c.type) ? 'num' : ''} ${c.className || ''} ${c.type === 'money' && Number(r[c.key]) < 0 ? 'neg' : ''}` }, v); }));
      return tr;
    }) : [h('tr', null, h('td', { colspan: columns.length, class: 'empty' }, opts.empty || 'No records found'))]));
    if (opts.footer) { const f = opts.footer(list); if (f) tbody.append(h('tr', { class: 'r-grand' }, columns.map(c => h('td', { class: ['money', 'number', 'pct'].includes(c.type) ? 'num' : '' }, f[c.key] === undefined ? '' : (c.type === 'money' ? PHA.money(f[c.key], { symbol: false }) : f[c.key]))))); }
    const pages = Math.ceil(list.length / state.size);
    pager.replaceChildren(opts.paginate === false ? '' : h('span', null, `${list.length ? start + 1 : 0}–${Math.min(start + state.size, list.length)} of ${list.length}`),
      opts.paginate === false || pages <= 1 ? '' : h('button', { class: 'btn small', disabled: state.page === 0, onclick: () => { state.page--; draw(); } }, '‹ Prev'),
      opts.paginate === false || pages <= 1 ? '' : h('button', { class: 'btn small', disabled: state.page >= pages - 1, onclick: () => { state.page++; draw(); } }, 'Next ›'));
  }
  function exportRows(format) {
    const cols = columns.filter(c => !c.noExport).map(c => ({ key: c.key, label: c.label, type: ['money', 'number', 'pct', 'date'].includes(c.type) ? c.type : 'text' }));
    const data = filtered().map(r => Object.fromEntries(cols.map(c => { const col = columns.find(x => x.key === c.key); return [c.key, col.exportValue ? col.exportValue(r) : (typeof r[c.key] === 'object' ? '' : r[c.key])]; })));
    PHA.download('POST', '/api/export-table', { module: opts.exportModule, format, title: opts.title || 'Export', subtitle: opts.subtitle || `Exported ${PHA.today()}`, columns: cols, rows: data });
  }
  wrap.append(opts.noTools ? '' : tools, h('div', { class: 'table-wrap' }, h('table', null, thead, tbody)), pager);
  draw();
  wrap.redraw = (newRows) => { if (newRows) rows = newRows; draw(); };
  return wrap;
};

// ---------- Page scaffolding ----------
PHA.pageHead = (title, sub, ...actions) => h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', null, title), sub ? h('div', { class: 'sub' }, sub) : null), h('div', { class: 'row no-print' }, actions));
PHA.tabs = (items, active, onSelect) => h('div', { class: 'tabs' }, items.filter(i => i.show !== false).map(i => h('a', { href: '#', class: i.id === active ? 'active' : '', onclick: (e) => { e.preventDefault(); onSelect(i.id); } }, i.label)));
PHA.kpi = (label, value, { hint, tone } = {}) => h('div', { class: `kpi ${tone || ''}` }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), hint ? h('div', { class: 'hint' }, hint) : null);
PHA.card = (title, ...kids) => h('div', { class: 'card' }, title ? h('div', { class: 'card-head' }, typeof title === 'string' ? h('h2', null, title) : title) : null, kids);
PHA.loading = () => h('div', { class: 'muted', style: { padding: '30px' } }, 'Loading…');
PHA.errorBox = (e) => h('div', { class: 'notice bad' }, e.message || String(e));
PHA.statusBadge = (row) => h('span', null, PHA.badge(row.status), ' ', PHA.demoTag(row));

// Workflow actions (approve / reject / cancel / reverse) for a document row.
PHA.docActions = (type, row, module, reload) => {
  const out = [];
  if (row.status === 'pending' && PHA.can(module, 'approve')) {
    out.push(h('button', { class: 'btn small green', onclick: async () => { try { await PHA.post(`/api/approvals/${type}/${row.id}/approve`); PHA.toast('Approved and posted to the ledger'); reload(); PHA.refreshBadge(); } catch (e) { PHA.toast(e.message, 'error'); } } }, 'Approve'));
    out.push(h('button', { class: 'btn small danger', onclick: async () => { const r = await PHA.confirm('Reject transaction', 'This will reject the transaction. It will not be posted.', { okLabel: 'Reject', danger: true, input: { label: 'Reason', type: 'textarea' } }); if (!r) return; try { await PHA.post(`/api/approvals/${type}/${row.id}/reject`, { reason: r }); PHA.toast('Rejected'); reload(); PHA.refreshBadge(); } catch (e) { PHA.toast(e.message, 'error'); } } }, 'Reject'));
  }
  if (row.status === 'pending' && (row.created_by === PHA.state.me.user.id || PHA.can(module, 'delete')))
    out.push(h('button', { class: 'btn small', onclick: async () => { if (!await PHA.confirm('Cancel transaction', 'Cancel this pending item? It has not been posted.')) return; try { await PHA.post(`/api/approvals/${type}/${row.id}/cancel`); PHA.toast('Cancelled'); reload(); PHA.refreshBadge(); } catch (e) { PHA.toast(e.message, 'error'); } } }, 'Cancel'));
  if (row.status === 'posted' && (PHA.can(module, 'approve') || PHA.can('journal', 'approve')))
    out.push(h('button', { class: 'btn small danger', title: 'Post an equal and opposite entry', onclick: () => PHA.reverseDialog(type, row, reload) }, 'Reverse'));
  return h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, out);
};
PHA.reverseDialog = (type, row, reload) => {
  PHA.formModal({ title: `Reverse ${row.ref || row.invoice_no || ''}`, size: 'narrow', submitLabel: 'Post reversal',
    intro: h('p', { class: 'notice warn' }, 'Records are never deleted. A reversal posts an equal and opposite journal entry and is recorded in the audit trail.'),
    fields: [{ name: 'date', label: 'Reversal date', type: 'date', value: PHA.today(), required: true }, { name: 'reason', label: 'Reason', type: 'textarea', required: true, full: true }],
    submit: async (v) => { await PHA.post(`/api/documents/${type}/${row.id}/reverse`, v); PHA.toast('Reversal posted'); reload(); } });
};
PHA.refreshBadge = async () => { try { const me = await PHA.get('/api/auth/me'); PHA.state.me = me; const b = document.querySelector('#nav-approvals .badge'); if (b) { b.textContent = me.pending_approvals; b.classList.toggle('hidden', !me.pending_approvals); } } catch { } };

// Shows a journal entry with its debit/credit lines.
PHA.showJournal = async (id) => {
  try {
    const e = await PHA.get(`/api/journal-entries/${id}`);
    PHA.modal({ title: `Journal entry ${e.ref}`, size: 'wide', body: h('div', null,
      h('div', { class: 'kv mb' }, h('div', null, 'Date'), h('div', null, PHA.date(e.date)), h('div', null, 'Description'), h('div', null, e.description), h('div', null, 'Source'), h('div', null, PHA.label(e.source_type), ' ', PHA.badge(e.entry_type, 'blue')),
        h('div', null, 'Created / approved by'), h('div', null, `${e.created_by_name || 'System'} / ${e.approved_by_name || '—'} · ${PHA.datetime(e.created_at)}`),
        e.reversal_of_ref ? [h('div', null, 'Reverses'), h('div', null, e.reversal_of_ref)] : null, e.reversed_by_ref ? [h('div', null, 'Reversed by'), h('div', null, PHA.badge('reversed'), ' ', e.reversed_by_ref)] : null),
      PHA.table([{ key: 'code', label: 'Code' }, { key: 'account_name', label: 'Account' }, { key: 'memo', label: 'Memo' }, { key: 'tags', label: 'Tags', value: r => [r.customer, r.supplier, r.title, r.author, r.department].filter(Boolean).join(' · ') }, { key: 'debit', label: 'Debit', type: 'money' }, { key: 'credit', label: 'Credit', type: 'money' }], e.lines, { search: false, paginate: false, print: false, footer: (l) => ({ account_name: 'Totals', debit: l.reduce((s, x) => s + x.debit, 0), credit: l.reduce((s, x) => s + x.credit, 0) }) })) });
  } catch (err) { PHA.toast(err.message, 'error'); }
};
PHA.jeLink = (row) => row.journal_entry_id ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); PHA.showJournal(row.journal_entry_id); } }, 'View entry') : '';
PHA.attachLink = (id, name) => id ? h('a', { href: `/api/attachments/${id}`, target: '_blank', rel: 'noopener' }, '📎 ', name || 'Receipt') : '';
