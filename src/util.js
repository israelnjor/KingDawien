'use strict';
// Shared helpers: money conversion, validation, errors, dates.

class AppError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}
const bad = (msg, details) => new AppError(400, msg, details);
const forbidden = (msg = 'You do not have permission to perform this action') => new AppError(403, msg);
const notFound = (what = 'Record') => new AppError(404, `${what} not found`);
const conflict = (msg) => new AppError(409, msg);

// Convert a decimal amount (number or string) to integer minor units.
function toMinor(v, field = 'amount', { allowZero = true, allowNegative = false } = {}) {
  if (v === null || v === undefined || v === '') {
    if (allowZero) return 0;
    throw bad(`${field} is required`);
  }
  const s = String(v).replace(/,/g, '').trim();
  if (!/^-?\d+(\.\d{1,4})?$/.test(s)) throw bad(`${field} must be a valid amount`);
  const n = Math.round(parseFloat(s) * 100);
  if (!Number.isSafeInteger(n)) throw bad(`${field} is too large`);
  if (!allowNegative && n < 0) throw bad(`${field} cannot be negative`);
  if (!allowZero && n === 0) throw bad(`${field} must be greater than zero`);
  return n;
}
const fromMinor = (n) => Math.round(Number(n || 0)) / 100;

function int(v, field, { min = null, required = true } = {}) {
  if (v === null || v === undefined || v === '') { if (required) throw bad(`${field} is required`); return null; }
  const n = Number(v);
  if (!Number.isInteger(n)) throw bad(`${field} must be a whole number`);
  if (min !== null && n < min) throw bad(`${field} must be at least ${min}`);
  return n;
}
function str(v, field, { required = true, max = 500 } = {}) {
  if (v === null || v === undefined || String(v).trim() === '') { if (required) throw bad(`${field} is required`); return null; }
  const s = String(v).trim();
  if (s.length > max) throw bad(`${field} is too long (max ${max} characters)`);
  return s;
}
function date(v, field = 'date', { required = true } = {}) {
  if (!v) { if (required) throw bad(`${field} is required`); return null; }
  const s = String(v).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(Date.parse(s + 'T00:00:00Z'))) throw bad(`${field} must be a valid date (YYYY-MM-DD)`);
  return s;
}
function oneOf(v, field, options) {
  if (!options.includes(v)) throw bad(`${field} must be one of: ${options.join(', ')}`);
  return v;
}
const today = () => new Date().toISOString().slice(0, 10);
const nowIso = () => new Date().toISOString();
function addDays(d, n) { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
function monthKey(d) { return d.slice(0, 7); }
function monthsBetween(from, to) {
  const out = []; let [y, m] = from.slice(0, 7).split('-').map(Number);
  const [ty, tm] = to.slice(0, 7).split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) { out.push(`${y}-${String(m).padStart(2, '0')}`); m++; if (m > 12) { m = 1; y++; } }
  return out;
}
function endOfMonth(ym) { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); }
function daysBetween(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400000); }

// Integer percentage of minor amount (rate given in percent).
const pct = (minor, ratePct) => Math.round(minor * Number(ratePct) / 100);

module.exports = { AppError, bad, forbidden, notFound, conflict, toMinor, fromMinor, int, str, date, oneOf, today, nowIso, addDays, monthKey, monthsBetween, endOfMonth, daysBetween, pct };
