'use strict';
// Lightweight dependency-free SVG charts with hover tooltips.
(() => {
  const NS = 'http://www.w3.org/2000/svg';
  const s = (tag, attrs = {}, ...kids) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) el.setAttribute(k, v); kids.forEach(k => el.append(k instanceof Node ? k : document.createTextNode(k))); return el; };
  const PALETTE = ['#1B2A4A', '#2E9E6B', '#5B7DB8', '#C98A1B', '#8FB9A8', '#B05A5A', '#7B6BA8', '#4BA3C3', '#A3A9B8'];
  const short = (v) => { const a = Math.abs(v); return (v < 0 ? '-' : '') + (a >= 1e6 ? (a / 1e6).toFixed(1) + 'M' : a >= 1e3 ? (a / 1e3).toFixed(0) + 'k' : a.toFixed(0)); };
  const monthLabel = (m) => { if (!/^\d{4}-\d{2}$/.test(m)) return m; const d = new Date(m + '-01T00:00:00'); return d.toLocaleDateString('en-GB', { month: 'short' }) + (m.endsWith('-01') ? ` ${m.slice(2, 4)}` : ''); };
  let tip;
  const showTip = (e, text) => { if (!tip) { tip = document.createElement('div'); tip.className = 'chart-tip'; document.body.append(tip); } tip.textContent = text; tip.style.display = 'block'; tip.style.left = (e.clientX + 12) + 'px'; tip.style.top = (e.clientY - 28) + 'px'; };
  const hideTip = () => { if (tip) tip.style.display = 'none'; };
  const hover = (el, text) => { el.addEventListener('mousemove', e => showTip(e, text)); el.addEventListener('mouseleave', hideTip); el.style.cursor = 'default'; return el; };
  const fmt = (v) => PHA.money(v);

  function niceScale(min, max) {
    if (min === max) { max = max + 1; }
    const range = max - min; const step0 = Math.pow(10, Math.floor(Math.log10(range / 4)));
    const step = [1, 2, 2.5, 5, 10].map(m => m * step0).find(st => range / st <= 5) || step0 * 10;
    return { min: Math.floor(min / step) * step, max: Math.ceil(max / step) * step, step };
  }
  function axes(svg, W, H, P, sc, labels) {
    for (let v = sc.min; v <= sc.max + 1e-9; v += sc.step) {
      const y = P.t + (H - P.t - P.b) * (1 - (v - sc.min) / (sc.max - sc.min));
      svg.append(s('line', { x1: P.l, x2: W - P.r, y1: y, y2: y, class: v === 0 ? 'axis' : 'grid-line' }), s('text', { x: P.l - 6, y: y + 3, 'text-anchor': 'end' }, short(v)));
    }
    const bw = (W - P.l - P.r) / labels.length; const every = Math.ceil(labels.length / 12);
    labels.forEach((l, i) => { if (i % every === 0) svg.append(s('text', { x: P.l + bw * i + bw / 2, y: H - P.b + 14, 'text-anchor': 'middle' }, monthLabel(l))); });
    return bw;
  }
  const legend = (series) => PHA.h('div', { class: 'legend' }, series.map((sr, i) => PHA.h('span', null, PHA.h('i', { style: { background: sr.color || PALETTE[i] } }), sr.name)));

  // series: [{name, values:[], color}], labels: []
  function bars(labels, series, { height = 240, stacked = false } = {}) {
    const W = 640, H = height, P = { t: 10, r: 10, b: 24, l: 46 };
    const all = series.flatMap(x => x.values); const sc = niceScale(Math.min(0, ...all), Math.max(0, ...all));
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img' });
    const bw = axes(svg, W, H, P, sc, labels);
    const y = (v) => P.t + (H - P.t - P.b) * (1 - (v - sc.min) / (sc.max - sc.min));
    const inner = bw * 0.72, each = inner / series.length;
    labels.forEach((l, i) => series.forEach((sr, j) => {
      const v = sr.values[i] || 0; const x = P.l + bw * i + (bw - inner) / 2 + each * j;
      svg.append(hover(s('rect', { x, y: Math.min(y(v), y(0)), width: Math.max(1, each - 2), height: Math.max(1, Math.abs(y(v) - y(0))), rx: 2, fill: sr.color || (v < 0 && series.length === 1 ? '#C84A4A' : PALETTE[j]) }), `${monthLabel(l)} · ${sr.name}: ${fmt(v)}`));
    }));
    return PHA.h('div', null, svg, series.length > 1 ? legend(series) : null);
  }
  function line(labels, series, { height = 240, area = true } = {}) {
    const W = 640, H = height, P = { t: 10, r: 10, b: 24, l: 46 };
    const all = series.flatMap(x => x.values); const sc = niceScale(Math.min(0, ...all), Math.max(0, ...all));
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img' });
    const bw = axes(svg, W, H, P, sc, labels);
    const y = (v) => P.t + (H - P.t - P.b) * (1 - (v - sc.min) / (sc.max - sc.min)); const x = (i) => P.l + bw * i + bw / 2;
    series.forEach((sr, j) => {
      const c = sr.color || PALETTE[j]; const pts = sr.values.map((v, i) => `${x(i)},${y(v || 0)}`).join(' ');
      if (area && series.length === 1) svg.append(s('polygon', { points: `${x(0)},${y(0)} ${pts} ${x(sr.values.length - 1)},${y(0)}`, fill: c, opacity: 0.08 }));
      svg.append(s('polyline', { points: pts, fill: 'none', stroke: c, 'stroke-width': 2.2, 'stroke-dasharray': sr.dashed ? '5 4' : null }));
      sr.values.forEach((v, i) => svg.append(hover(s('circle', { cx: x(i), cy: y(v || 0), r: 3.2, fill: '#fff', stroke: c, 'stroke-width': 2 }), `${monthLabel(labels[i])} · ${sr.name}: ${fmt(v)}`)));
    });
    return PHA.h('div', null, svg, series.length > 1 ? legend(series) : null);
  }
  // items: [{label, value}]
  function donut(items, { size = 200 } = {}) {
    const total = items.reduce((a, b) => a + Math.max(0, b.value), 0) || 1;
    const R = 80, r = 52, C = 100; const svg = s('svg', { viewBox: '0 0 200 200', class: 'chart', style: `max-width:${size}px`, role: 'img' });
    let a0 = -Math.PI / 2;
    items.forEach((it, i) => {
      const frac = Math.max(0, it.value) / total; if (!frac) return; const a1 = a0 + frac * Math.PI * 2 - 1e-4; const large = a1 - a0 > Math.PI ? 1 : 0;
      const p = (rad, ang) => `${C + rad * Math.cos(ang)},${C + rad * Math.sin(ang)}`;
      svg.append(hover(s('path', { d: `M${p(R, a0)} A${R},${R} 0 ${large} 1 ${p(R, a1)} L${p(r, a1)} A${r},${r} 0 ${large} 0 ${p(r, a0)} Z`, fill: PALETTE[i % PALETTE.length] }), `${it.label}: ${fmt(it.value)} (${(frac * 100).toFixed(1)}%)`));
      a0 = a1 + 1e-4;
    });
    svg.append(s('text', { x: 100, y: 97, 'text-anchor': 'middle', style: 'font-size:11px' }, 'Total'), s('text', { x: 100, y: 114, 'text-anchor': 'middle', style: 'font-size:13px;font-weight:700;fill:#1B2A4A' }, short(total)));
    return PHA.h('div', { class: 'row', style: { alignItems: 'center', flexWrap: 'nowrap' } }, PHA.h('div', { style: { flex: '0 0 ' + size + 'px' } }, svg),
      PHA.h('div', { class: 'legend', style: { flexDirection: 'column', gap: '6px' } }, items.map((it, i) => PHA.h('span', null, PHA.h('i', { style: { background: PALETTE[i % PALETTE.length] } }), `${it.label} — ${PHA.pct(it.value / total * 100)}`))));
  }
  function hbars(items, { color = PALETTE[1] } = {}) {
    const max = Math.max(...items.map(i => Math.abs(i.value)), 1);
    return PHA.h('div', { style: { display: 'grid', gap: '7px' } }, items.map(it => PHA.h('div', null,
      PHA.h('div', { class: 'row small', style: { justifyContent: 'space-between' } }, PHA.h('span', null, it.label), PHA.h('strong', null, PHA.money(it.value))),
      PHA.h('div', { style: { height: '7px', background: '#eef1f6', borderRadius: '4px', marginTop: '3px' } }, PHA.h('div', { style: { width: `${Math.abs(it.value) / max * 100}%`, height: '100%', background: it.value < 0 ? '#C84A4A' : color, borderRadius: '4px' } })))));
  }
  PHA.charts = { bars, line, donut, hbars, PALETTE };
})();
