'use strict';
// Perpetual inventory using weighted-average cost. Each title keeps quantity and
// total stock value, so inventory value always equals the Book Inventory ledger.
const db = require('./db');
const { bad } = require('./util');

function title(id) { const t = db.one('SELECT * FROM titles WHERE id=?', id); if (!t) throw bad('Book title not found'); return t; }

// Add stock at a total cost. Returns unit cost.
function receive({ title_id, qty, total_cost, date, type = 'receipt', source_type, source_id, ref, notes, created_by, journal_entry_id, is_demo }) {
  const t = title(title_id);
  if (qty <= 0) throw bad('Quantity must be positive');
  const newQty = t.qty_on_hand + qty, newVal = t.stock_value + total_cost;
  db.run('UPDATE titles SET qty_on_hand=?, stock_value=?, avg_cost=? WHERE id=?', newQty, newVal, newQty > 0 ? Math.round(newVal / newQty) : t.avg_cost, t.id);
  db.insert('inventory_movements', { date, title_id, type, qty, unit_cost: Math.round(total_cost / qty), total_cost, source_type, source_id, ref, notes, created_by, journal_entry_id, is_demo: is_demo ? 1 : 0 });
  return Math.round(total_cost / qty);
}

// Cost of issuing qty units at current average cost (without changing stock).
function issueCost(title_id, qty) {
  const t = title(title_id);
  if (qty > t.qty_on_hand) throw bad(`Insufficient stock for "${t.title}": ${t.qty_on_hand} on hand, ${qty} requested`);
  return qty === t.qty_on_hand ? t.stock_value : Math.round(t.stock_value * qty / t.qty_on_hand);
}

// Remove stock; returns total cost removed.
function issue({ title_id, qty, date, type, source_type, source_id, ref, notes, created_by, journal_entry_id, is_demo, cost = null }) {
  const t = title(title_id);
  const c = cost == null ? issueCost(title_id, qty) : cost;
  if (qty > t.qty_on_hand) throw bad(`Insufficient stock for "${t.title}"`);
  const newQty = t.qty_on_hand - qty, newVal = t.stock_value - c;
  db.run('UPDATE titles SET qty_on_hand=?, stock_value=?, avg_cost=? WHERE id=?', newQty, newVal, newQty > 0 ? Math.round(newVal / newQty) : t.avg_cost, t.id);
  db.insert('inventory_movements', { date, title_id, type, qty: -qty, unit_cost: qty ? Math.round(c / qty) : 0, total_cost: -c, source_type, source_id, ref, notes, created_by, journal_entry_id, is_demo: is_demo ? 1 : 0 });
  return c;
}

// Undo the stock effects of a document (used by reversals).
function reverseMovements(source_type, source_id, date, created_by) {
  for (const m of db.all("SELECT * FROM inventory_movements WHERE source_type=? AND source_id=? AND type<>'reversal'", source_type, source_id)) {
    const t = title(m.title_id);
    if (m.qty > 0 && t.qty_on_hand < m.qty) throw bad(`Cannot reverse: ${m.qty} copies of "${t.title}" have already been sold or issued`);
    const newQty = t.qty_on_hand - m.qty, newVal = t.stock_value - m.total_cost;
    db.run('UPDATE titles SET qty_on_hand=?, stock_value=?, avg_cost=? WHERE id=?', newQty, newVal, newQty > 0 ? Math.round(newVal / newQty) : t.avg_cost, t.id);
    db.insert('inventory_movements', { date, title_id: m.title_id, type: 'reversal', qty: -m.qty, unit_cost: m.unit_cost, total_cost: -m.total_cost, source_type, source_id, ref: m.ref, notes: 'Reversal', created_by, is_demo: m.is_demo });
  }
}

// Stock position for a title as at a date (from movements).
function positionAt(title_id, asOf) {
  const r = db.one('SELECT COALESCE(SUM(qty),0) q, COALESCE(SUM(total_cost),0) v FROM inventory_movements WHERE title_id=? AND date<=?', title_id, asOf);
  return { qty: r.q, value: r.v };
}

module.exports = { receive, issue, issueCost, reverseMovements, positionAt };
