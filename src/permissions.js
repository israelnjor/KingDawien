'use strict';
// Role-based + per-user permission model. Enforced on every API call.
const db = require('./db');
const { forbidden } = require('./util');

const ACTIONS = ['view', 'create', 'edit', 'approve', 'delete', 'export', 'print'];

const MODULES = {
  dashboard: 'Executive Dashboard',
  accounts: 'Chart of Accounts',
  journal: 'Journal Entries & General Ledger',
  sales: 'Sales & Revenue',
  receivables: 'Customers & Receivables',
  expenses: 'Expenses',
  payables: 'Suppliers & Payables',
  pettycash: 'Petty Cash',
  banking: 'Banking & Cash',
  inventory: 'Inventory & Production',
  royalties: 'Authors & Royalties',
  budgets: 'Budgets & Projections',
  reports: 'Financial Reports',
  insights: 'Management Insights',
  users: 'User Management',
  settings: 'System Settings',
  audit: 'Audit Trail',
  backup: 'Backup & Recovery',
};

// Confidential information scopes. Without the scope, the data is filtered out server-side.
const SCOPES = {
  company_revenue: 'Company-wide revenue',
  company_expenses: 'Total company expenses',
  profitability: 'Net profit and profitability',
  bank_balances: 'Bank balances',
  cash_balances: 'Cash balances (cash on hand & petty cash)',
  payroll: 'Payroll and staff compensation',
  royalty_agreements: 'Author royalty agreements',
  supplier_payments: 'Supplier payment records',
  projections: 'Financial projections',
  budgets: 'Budgets',
  management_reports: 'Management reports & insights',
};

const all = (...acts) => acts;
const FULL = ACTIONS;
function perms(spec) { return spec; }

const DEFAULT_ROLES = [
  {
    name: 'Head Administrator', is_super: 1, description: 'Complete access to every module, user administration and system settings.',
    permissions: Object.fromEntries(Object.keys(MODULES).map(m => [m, FULL])), scopes: Object.keys(SCOPES), default_approval_limit: null,
  },
  {
    name: 'Finance Manager', description: 'Financial management, budgets, reporting and approvals within limits.',
    permissions: perms({
      dashboard: all('view', 'export', 'print'), accounts: all('view', 'create', 'edit', 'export', 'print'),
      journal: all('view', 'create', 'approve', 'export', 'print'), sales: all('view', 'approve', 'export', 'print'),
      receivables: all('view', 'approve', 'export', 'print'), expenses: all('view', 'approve', 'export', 'print'),
      payables: all('view', 'approve', 'export', 'print'), pettycash: all('view', 'approve', 'export', 'print'),
      banking: all('view', 'approve', 'export', 'print'), inventory: all('view', 'approve', 'export', 'print'),
      royalties: all('view', 'create', 'approve', 'export', 'print'), budgets: FULL, reports: all('view', 'export', 'print'),
      insights: all('view', 'export', 'print'), audit: all('view'),
    }),
    scopes: Object.keys(SCOPES), default_approval_limit: 5000000, // GHS 50,000.00
  },
  {
    name: 'Accountant', description: 'Journal entries, income & expenses, payables/receivables and reconciliations.',
    permissions: perms({
      dashboard: all('view'), accounts: all('view', 'export', 'print'),
      journal: all('view', 'create', 'edit', 'export', 'print'), sales: all('view', 'create', 'edit', 'export', 'print'),
      receivables: all('view', 'create', 'edit', 'export', 'print'), expenses: all('view', 'create', 'edit', 'export', 'print'),
      payables: all('view', 'create', 'edit', 'export', 'print'), pettycash: all('view', 'create', 'export', 'print'),
      banking: all('view', 'create', 'edit', 'export', 'print'), inventory: all('view', 'create', 'edit', 'export', 'print'),
      royalties: all('view', 'create', 'export', 'print'), budgets: all('view'), reports: all('view', 'export', 'print'),
    }),
    scopes: ['company_revenue', 'company_expenses', 'profitability', 'bank_balances', 'cash_balances', 'supplier_payments', 'royalty_agreements'],
    default_approval_limit: 0,
  },
  {
    name: 'Cashier', description: 'Daily sales receipts, cash transactions and assigned petty cash.',
    permissions: perms({
      dashboard: all('view'), sales: all('view', 'create', 'print'), receivables: all('view', 'create', 'print'),
      pettycash: all('view', 'create', 'print'), banking: all('view'),
    }),
    scopes: ['cash_balances'], default_approval_limit: 0,
  },
  {
    name: 'Sales Officer', description: 'Customer sales, invoices and sales performance for assigned customers.',
    permissions: perms({
      dashboard: all('view'), sales: all('view', 'create', 'print', 'export'), receivables: all('view', 'create', 'print'),
      inventory: all('view'),
    }),
    scopes: [], default_approval_limit: 0,
  },
  {
    name: 'Management Viewer', description: 'Read-only access to approved dashboards, statements and summaries.',
    permissions: perms({
      dashboard: all('view', 'print', 'export'), reports: all('view', 'print', 'export'), insights: all('view', 'print', 'export'),
      budgets: all('view'),
    }),
    scopes: ['company_revenue', 'company_expenses', 'profitability', 'bank_balances', 'cash_balances', 'budgets', 'projections', 'management_reports'],
    default_approval_limit: 0,
  },
];

function seedRoles() {
  for (const r of DEFAULT_ROLES) {
    const ex = db.one('SELECT id FROM roles WHERE name=?', r.name);
    if (ex) continue;
    db.insert('roles', {
      name: r.name, description: r.description, is_system: 1, is_super: r.is_super || 0,
      permissions: JSON.stringify(r.permissions), scopes: JSON.stringify(r.scopes), default_approval_limit: r.default_approval_limit,
    });
  }
}

// Compute effective permissions for a user (role + individual overrides).
function effective(user) {
  const role = db.one('SELECT * FROM roles WHERE id=?', user.role_id);
  const out = { isSuper: !!(role && role.is_super), role: role ? role.name : null, perms: {}, scopes: new Set() };
  const rp = role ? JSON.parse(role.permissions || '{}') : {};
  for (const m of Object.keys(MODULES)) out.perms[m] = new Set(out.isSuper ? ACTIONS : (rp[m] || []));
  for (const s of (role ? JSON.parse(role.scopes || '[]') : [])) out.scopes.add(s);
  if (out.isSuper) Object.keys(SCOPES).forEach(s => out.scopes.add(s));
  if (!out.isSuper) {
    for (const o of db.all('SELECT * FROM user_overrides WHERE user_id=?', user.id)) {
      if (o.kind === 'perm') {
        const [m, a] = o.key.split('.');
        if (!out.perms[m] || !ACTIONS.includes(a)) continue;
        if (o.effect === 'allow') out.perms[m].add(a); else out.perms[m].delete(a);
      } else if (SCOPES[o.key]) {
        if (o.effect === 'allow') out.scopes.add(o.key); else out.scopes.delete(o.key);
      }
    }
  }
  out.approvalLimit = user.approval_limit != null ? user.approval_limit : (role ? role.default_approval_limit : 0);
  if (out.isSuper) out.approvalLimit = null; // unlimited
  return out;
}

function can(ctx, module, action) { return !!(ctx.eff && ctx.eff.perms[module] && ctx.eff.perms[module].has(action)); }
function hasScope(ctx, scope) { return !!(ctx.eff && ctx.eff.scopes.has(scope)); }
function require_(ctx, module, action) {
  if (!can(ctx, module, action)) throw forbidden(`Access denied: you need '${action}' permission on ${MODULES[module] || module}`);
}
function requireScope(ctx, scope) {
  if (!hasScope(ctx, scope)) throw forbidden(`Access denied: '${SCOPES[scope]}' is restricted information`);
}
function serialize(eff) {
  const perms = {};
  for (const [m, s] of Object.entries(eff.perms)) perms[m] = [...s];
  return { isSuper: eff.isSuper, role: eff.role, perms, scopes: [...eff.scopes], approvalLimit: eff.approvalLimit };
}

module.exports = { ACTIONS, MODULES, SCOPES, DEFAULT_ROLES, seedRoles, effective, can, hasScope, require: require_, requireScope, serialize };
