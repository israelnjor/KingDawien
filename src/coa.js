'use strict';
// Default publishing-house chart of accounts and system configuration.
const db = require('./db');
const { TYPE_NORMAL } = require('./ledger');

// [code, name, type, parentCode|null, opts]
const H = { is_header: 1 };
const CHART = [
  ['1000', 'Assets', 'asset', null, H],
  ['1100', 'Cash and Cash Equivalents', 'asset', '1000', { ...H, cf_category: 'cash' }],
  ['1110', 'Cash on Hand', 'asset', '1100', { system_key: 'cash_on_hand', cf_category: 'cash', sensitivity: 'cash' }],
  ['1120', 'Petty Cash', 'asset', '1100', { system_key: 'petty_cash', cf_category: 'cash', sensitivity: 'cash' }],
  ['1130', 'Bank – Main Operating Account', 'asset', '1100', { system_key: 'bank_main', cf_category: 'cash', sensitivity: 'bank' }],
  ['1140', 'Bank – Savings Account', 'asset', '1100', { cf_category: 'cash', sensitivity: 'bank' }],
  ['1150', 'Mobile Money Wallet', 'asset', '1100', { cf_category: 'cash', sensitivity: 'bank' }],
  ['1200', 'Receivables', 'asset', '1000', H],
  ['1210', 'Accounts Receivable – Trade', 'asset', '1200', { system_key: 'ar' }],
  ['1220', 'Staff Advances', 'asset', '1200', {}],
  ['1230', 'Royalty Advances to Authors', 'asset', '1200', { system_key: 'royalty_advances' }],
  ['1300', 'Inventory', 'asset', '1000', H],
  ['1310', 'Book Inventory – Finished Goods', 'asset', '1300', { system_key: 'inventory' }],
  ['1320', 'Printing Materials (Paper, Ink, Plates)', 'asset', '1300', {}],
  ['1330', 'Work in Progress – Titles in Production', 'asset', '1300', {}],
  ['1400', 'Prepayments and Tax Assets', 'asset', '1000', H],
  ['1410', 'Prepaid Expenses', 'asset', '1400', {}],
  ['1420', 'VAT / Levies Recoverable (Input Tax)', 'asset', '1400', { system_key: 'input_tax' }],
  ['1430', 'Withholding Tax Credits', 'asset', '1400', {}],
  ['1500', 'Non-Current Assets', 'asset', '1000', { ...H, cf_category: 'investing' }],
  ['1510', 'Printing Equipment', 'asset', '1500', { cf_category: 'investing' }],
  ['1520', 'Office Furniture and Equipment', 'asset', '1500', { cf_category: 'investing' }],
  ['1530', 'Motor Vehicles', 'asset', '1500', { cf_category: 'investing' }],
  ['1540', 'Computers and Software', 'asset', '1500', { cf_category: 'investing' }],
  ['1590', 'Accumulated Depreciation', 'asset', '1500', { cf_category: 'operating', normal_balance: 'credit', system_key: 'accum_depr' }],

  ['2000', 'Liabilities', 'liability', null, H],
  ['2100', 'Current Liabilities', 'liability', '2000', H],
  ['2110', 'Accounts Payable – Trade', 'liability', '2100', { system_key: 'ap' }],
  ['2120', 'Author Royalties Payable', 'liability', '2100', { system_key: 'royalties_payable' }],
  ['2130', 'Accrued Expenses', 'liability', '2100', {}],
  ['2140', 'Salaries and Wages Payable', 'liability', '2100', { sensitivity: 'payroll' }],
  ['2150', 'SSNIT Contributions Payable', 'liability', '2100', { sensitivity: 'payroll' }],
  ['2160', 'PAYE Payable', 'liability', '2100', { sensitivity: 'payroll' }],
  ['2170', 'VAT / Levies Payable (Output Tax)', 'liability', '2100', { system_key: 'output_tax' }],
  ['2180', 'Withholding Tax Payable', 'liability', '2100', { system_key: 'wht_payable' }],
  ['2190', 'Customer Deposits / Advance Orders', 'liability', '2100', {}],
  ['2195', 'Corporate Income Tax Payable', 'liability', '2100', {}],
  ['2200', 'Non-Current Liabilities', 'liability', '2000', { ...H, cf_category: 'financing' }],
  ['2210', 'Loans Payable', 'liability', '2200', { cf_category: 'financing', system_key: 'loans_payable' }],

  ['3000', 'Equity', 'equity', null, { ...H, cf_category: 'financing' }],
  ['3100', 'Share Capital', 'equity', '3000', { cf_category: 'financing', system_key: 'share_capital' }],
  ['3200', 'Retained Earnings', 'equity', '3000', { cf_category: 'none', system_key: 'retained_earnings' }],
  ['3300', 'Opening Balance Equity', 'equity', '3000', { cf_category: 'none', system_key: 'opening_equity' }],
  ['3400', 'Owner Drawings / Dividends', 'equity', '3000', { cf_category: 'financing', normal_balance: 'debit' }],

  ['4000', 'Revenue', 'revenue', null, H],
  ['4100', 'Book Sales Revenue', 'revenue', '4000', { system_key: 'rev_books' }],
  ['4200', 'Printing Services Revenue', 'revenue', '4000', { system_key: 'rev_printing' }],
  ['4300', 'Publishing Contract Revenue', 'revenue', '4000', { system_key: 'rev_contracts' }],
  ['4400', 'Distribution Revenue', 'revenue', '4000', { system_key: 'rev_distribution' }],
  ['4500', 'Rights and Licensing Revenue', 'revenue', '4000', {}],
  ['4900', 'Sales Discounts and Returns', 'revenue', '4000', { system_key: 'sales_discounts', normal_balance: 'debit' }],

  ['5000', 'Cost of Sales', 'cost_of_sales', null, H],
  ['5100', 'Cost of Books Sold', 'cost_of_sales', '5000', { system_key: 'cogs' }],
  ['5200', 'Cost of Printing (Services)', 'cost_of_sales', '5000', { system_key: 'cost_printing' }],
  ['5300', 'Author Royalties', 'cost_of_sales', '5000', { system_key: 'royalty_expense' }],
  ['5400', 'Freelance Editorial and Design (Direct)', 'cost_of_sales', '5000', {}],
  ['5500', 'Inventory Write-offs (Damaged Stock)', 'cost_of_sales', '5000', { system_key: 'inventory_writeoff' }],

  ['6000', 'Operating Expenses', 'expense', null, H],
  ['6100', 'Editorial Expenses', 'expense', '6000', {}],
  ['6150', 'Complimentary and Review Copies', 'expense', '6000', { system_key: 'complimentary' }],
  ['6200', 'Marketing and Advertising', 'expense', '6000', {}],
  ['6300', 'Staff Salaries and Wages', 'expense', '6000', { sensitivity: 'payroll' }],
  ['6310', 'Employer SSNIT Contributions', 'expense', '6000', { sensitivity: 'payroll' }],
  ['6320', 'Staff Welfare and Training', 'expense', '6000', {}],
  ['6400', 'Rent', 'expense', '6000', {}],
  ['6500', 'Utilities (Electricity, Water)', 'expense', '6000', {}],
  ['6550', 'Internet and Telephone', 'expense', '6000', {}],
  ['6600', 'Transportation and Delivery', 'expense', '6000', {}],
  ['6700', 'Office Expenses and Stationery', 'expense', '6000', {}],
  ['6750', 'Repairs and Maintenance', 'expense', '6000', {}],
  ['6800', 'Professional and Legal Fees', 'expense', '6000', {}],
  ['6850', 'Insurance', 'expense', '6000', {}],
  ['6900', 'Depreciation', 'expense', '6000', {}],
  ['6950', 'Bank Charges', 'expense', '6000', { system_key: 'bank_charges' }],
  ['6990', 'Cash Over / Short', 'expense', '6000', { system_key: 'cash_over_short' }],

  ['7000', 'Other Income', 'other_income', null, H],
  ['7100', 'Interest Income', 'other_income', '7000', { system_key: 'interest_income' }],
  ['7200', 'Foreign Exchange Gains', 'other_income', '7000', {}],
  ['7300', 'Miscellaneous Income', 'other_income', '7000', {}],

  ['8000', 'Other Expenses', 'other_expense', null, H],
  ['8100', 'Interest Expense', 'other_expense', '8000', {}],
  ['8200', 'Foreign Exchange Losses', 'other_expense', '8000', {}],
  ['8300', 'Corporate Income Tax Expense', 'other_expense', '8000', {}],
];

function seedChart() {
  if (db.one('SELECT COUNT(*) c FROM accounts').c > 0) return;
  for (const [code, name, type, parent, o] of CHART) {
    const parentId = parent ? db.one('SELECT id FROM accounts WHERE code=?', parent).id : null;
    db.insert('accounts', {
      code, name, type, parent_id: parentId, is_header: o.is_header || 0, normal_balance: o.normal_balance || TYPE_NORMAL[type],
      cf_category: o.cf_category || (['asset', 'liability'].includes(type) ? 'operating' : ['equity'].includes(type) ? 'financing' : 'none'),
      sensitivity: o.sensitivity || null, system_key: o.system_key || null,
    });
  }
}

function seedConfig() {
  const defaults = {
    'company.name': 'Publishing House Ltd',
    'company.address': 'Accra, Ghana', 'company.tin': '', 'company.phone': '', 'company.email': '',
    'company.base_currency': 'GHS', 'company.fiscal_year_start_month': 1,
    'security.session_idle_minutes': 15, 'security.session_absolute_hours': 12, 'security.max_failed_logins': 5,
    'security.lockout_minutes': 15, 'security.password_min_length': 10, 'security.require_2fa_for_admins': false,
    'approval.rules': { sales: false, receivables: false, expenses: true, payables: true, pettycash: true, banking: true, journal: true, inventory: true, royalties: true },
    'approval.allow_self_approval': true,
    'approval.second_approval_above': 2000000, // GHS 20,000: above this a different person must approve
    'sales.channels': ['Direct book sales', 'Bookshops and bookstores', 'Schools and educational institutions', 'Online sales', 'Wholesale distributors', 'Corporate and institutional orders'],
    'sales.default_tax_code': '',
    'demo.active': false,
  };
  for (const [k, v] of Object.entries(defaults)) if (db.getSetting(k) === null) db.setSetting(k, v);

  if (!db.one('SELECT 1 FROM currencies LIMIT 1')) {
    db.insert('currencies', { code: 'GHS', name: 'Ghana Cedi', symbol: 'GH₵', rate_to_base: 1, is_base: 1 });
    db.insert('currencies', { code: 'USD', name: 'US Dollar', symbol: '$', rate_to_base: 15.5 });
    db.insert('currencies', { code: 'GBP', name: 'British Pound', symbol: '£', rate_to_base: 19.6 });
    db.insert('currencies', { code: 'EUR', name: 'Euro', symbol: '€', rate_to_base: 16.8 });
    db.insert('currencies', { code: 'NGN', name: 'Nigerian Naira', symbol: '₦', rate_to_base: 0.0098 });
  }
  if (!db.one('SELECT 1 FROM tax_rates LIMIT 1')) {
    const out = db.one("SELECT id FROM accounts WHERE system_key='output_tax'").id;
    const inp = db.one("SELECT id FROM accounts WHERE system_key='input_tax'").id;
    const wht = db.one("SELECT id FROM accounts WHERE system_key='wht_payable'").id;
    const note = 'Default configured rate – confirm current rates with the Ghana Revenue Authority before use.';
    db.insert('tax_rates', { code: 'EXEMPT', name: 'VAT Exempt (e.g. printed books)', rate: 0, kind: 'output', account_id: out, notes: note });
    db.insert('tax_rates', { code: 'VAT-STD', name: 'VAT Standard + NHIL + GETFund (combined)', rate: 20, kind: 'output', account_id: out, notes: note });
    db.insert('tax_rates', { code: 'VAT-IN', name: 'Input VAT + levies (combined)', rate: 20, kind: 'input', account_id: inp, notes: note });
    db.insert('tax_rates', { code: 'WHT-GOODS', name: 'Withholding Tax – Supply of goods', rate: 3, kind: 'withholding', account_id: wht, notes: note });
    db.insert('tax_rates', { code: 'WHT-SERV', name: 'Withholding Tax – Supply of services', rate: 7.5, kind: 'withholding', account_id: wht, notes: note });
    db.insert('tax_rates', { code: 'WHT-ROY', name: 'Withholding Tax – Royalties (resident)', rate: 10, kind: 'withholding', account_id: wht, notes: note });
  }
  if (!db.one('SELECT 1 FROM departments LIMIT 1')) {
    for (const d of ['Editorial', 'Production & Printing', 'Sales & Distribution', 'Marketing', 'Administration', 'Finance']) db.insert('departments', { name: d });
  }
  // Default cash & bank register entries linked to GL accounts.
  if (!db.one('SELECT 1 FROM bank_accounts LIMIT 1')) {
    const id = (k) => db.one('SELECT id FROM accounts WHERE code=?', k).id;
    db.insert('bank_accounts', { name: 'Cash on Hand', kind: 'cash', gl_account_id: id('1110') });
    db.insert('bank_accounts', { name: 'Petty Cash', kind: 'petty_cash', gl_account_id: id('1120') });
    db.insert('bank_accounts', { name: 'Main Operating Account', bank_name: 'GCB Bank', account_number: '', kind: 'bank', gl_account_id: id('1130') });
    db.insert('bank_accounts', { name: 'Savings Account', bank_name: 'Ecobank Ghana', account_number: '', kind: 'bank', gl_account_id: id('1140') });
    db.insert('bank_accounts', { name: 'Mobile Money (MoMo)', bank_name: 'MTN MoMo', kind: 'mobile_money', gl_account_id: id('1150') });
  }
}

module.exports = { CHART, seedChart, seedConfig };
