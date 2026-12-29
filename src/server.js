'use strict';
// HTTP(S) server, router, session handling and security headers.
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const db = require('./db');
const auth = require('./auth');
const perms = require('./permissions');
const { AppError } = require('./util');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const routes = [];
const TLS = !!(process.env.PHA_TLS_CERT && process.env.PHA_TLS_KEY);

function add(method, pattern, opts, handler) {
  if (typeof opts === 'function') { handler = opts; opts = {}; }
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, opts: { auth: true, ...opts }, handler });
}
const api = {
  get: (p, o, h) => add('GET', p, o, h), post: (p, o, h) => add('POST', p, o, h),
  put: (p, o, h) => add('PUT', p, o, h), del: (p, o, h) => add('DELETE', p, o, h),
};

function parseCookies(h) {
  const out = {};
  for (const part of String(h || '').split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
  return out;
}
function sessionCookie(token, maxAgeSec) {
  return `pha_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${TLS || process.env.PHA_SECURE_COOKIE === '1' ? '; Secure' : ''}`;
}

const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
if (TLS) SEC_HEADERS['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const payload = isBuf ? body : JSON.stringify(body);
  res.writeHead(status, { ...SEC_HEADERS, 'Cache-Control': 'no-store', 'Content-Type': isBuf ? headers['Content-Type'] : 'application/json; charset=utf-8', ...headers });
  res.end(payload);
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
function serveStatic(req, res, urlPath) {
  let p = decodeURIComponent(urlPath);
  if (p === '/' || !path.extname(p)) p = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, { error: 'Forbidden' });
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, { error: 'Not found' });
    res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

function readBody(req, limit = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new AppError(413, 'Request too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new AppError(400, 'Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

async function handleApi(req, res, url) {
  const method = req.method;
  const route = routes.find(r => r.method === method && r.re.test(url.pathname));
  if (!route) return send(res, 404, { error: 'Unknown API endpoint' });
  // CSRF defence: state-changing requests must carry a custom header (blocked cross-site by CORS) on top of SameSite=Strict cookies.
  if (method !== 'GET' && req.headers['x-pha-request'] !== '1') return send(res, 403, { error: 'Missing request header' });
  const m = url.pathname.match(route.re);
  const params = {}; route.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
  const cookies = parseCookies(req.headers.cookie);
  const ip = (req.socket.remoteAddress || '').replace('::ffff:', '');
  const ctx = { ip, ua: req.headers['user-agent'] || '', params, query: Object.fromEntries(url.searchParams), body: {}, cookies, res, setCookie: [] };
  try {
    if (method !== 'GET') ctx.body = await readBody(req);
    if (route.opts.auth !== false || route.opts.stage) {
      const s = auth.loadSession(cookies.pha_session);
      if (!s || s.expired) {
        if (route.opts.auth === false) { /* optional */ } else
          return send(res, 401, { error: s && s.expired ? 'Your session expired due to inactivity. Please sign in again.' : 'Please sign in', code: 'AUTH' }, { 'Set-Cookie': sessionCookie('', 0) });
      } else {
        const user = db.one('SELECT * FROM users WHERE id=?', s.user_id);
        if (!user || !user.is_active) { auth.destroySession(cookies.pha_session); return send(res, 401, { error: 'Account is not active', code: 'AUTH' }); }
        if (s.stage !== 'full' && route.opts.stage !== s.stage) return send(res, 401, { error: 'Two-factor verification required', code: '2FA' });
        if (s.stage === 'full' && user.must_change_password && !route.opts.allowPwChange && route.opts.auth !== false) return send(res, 403, { error: 'You must change your temporary password first', code: 'PWCHANGE' });
        auth.touchSession(s);
        ctx.session = s; ctx.token = cookies.pha_session; ctx.user = user; ctx.eff = perms.effective(user);
      }
    }
    if (route.opts.perm) perms.require(ctx, route.opts.perm[0], route.opts.perm[1]);
    if (route.opts.scope) perms.requireScope(ctx, route.opts.scope);
    if (route.opts.superOnly && !(ctx.eff && ctx.eff.isSuper)) throw new AppError(403, 'Only the Head Administrator can do this');
    const out = await route.handler(ctx);
    const headers = {};
    if (ctx.setCookie.length) headers['Set-Cookie'] = ctx.setCookie;
    if (out && out.__file) {
      const f = out.__file;
      return send(res, 200, f.buffer, { ...headers, 'Content-Type': f.mime, 'Content-Disposition': `${f.inline ? 'inline' : 'attachment'}; filename="${f.name.replace(/[^\w.\- ]/g, '_')}"` });
    }
    send(res, 200, out === undefined ? { ok: true } : out, headers);
  } catch (e) {
    if (e instanceof AppError) return send(res, e.status, { error: e.message, details: e.details, code: e.code });
    const msg = String(e && e.message || e);
    if (/UNIQUE constraint failed/.test(msg)) return send(res, 409, { error: 'A record with the same reference already exists (duplicate prevented)' });
    if (/cannot be (edited|deleted)|append-only/.test(msg)) return send(res, 400, { error: msg.replace(/^.*?: /, '') });
    console.error('[error]', method, url.pathname, e);
    send(res, 500, { error: 'An unexpected error occurred. The operation was not saved.' });
  }
}

function createServer() {
  const handler = (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return handleApi(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
    serveStatic(req, res, url.pathname);
  };
  if (TLS) return https.createServer({ cert: fs.readFileSync(process.env.PHA_TLS_CERT), key: fs.readFileSync(process.env.PHA_TLS_KEY) }, handler);
  return http.createServer(handler);
}

// In-process route invocation (used by the demo-data seeder and tests).
async function call(method, pathname, { user, body = {}, query = {} } = {}) {
  const route = routes.find(r => r.method === method && r.re.test(pathname));
  if (!route) throw new Error(`No route ${method} ${pathname}`);
  const m = pathname.match(route.re); const params = {}; route.keys.forEach((k, i) => { params[k] = m[i + 1]; });
  const ctx = { ip: '127.0.0.1', ua: 'internal', params, query, body, cookies: {}, setCookie: [], user, eff: user ? perms.effective(user) : null };
  if (route.opts.superOnly && !(ctx.eff && ctx.eff.isSuper)) throw new AppError(403, 'Only the Head Administrator can do this');
  if (route.opts.perm) perms.require(ctx, route.opts.perm[0], route.opts.perm[1]);
  if (route.opts.scope) perms.requireScope(ctx, route.opts.scope);
  return route.handler(ctx);
}

module.exports = { api, createServer, sessionCookie, TLS, call };
