# Publishing House Accounting Management System

A complete, multi-user double-entry accounting system for a book publishing house. Every
module posts automatic journal entries to one general ledger, and every financial statement
is generated from that ledger. Nobody can type a figure into a report.

* **Base currency:** Ghana cedi (GHS). Extra currencies can be configured with exchange rates.
* **Runs on:** Node.js 22.5 or newer, and nothing else. There are **no third-party packages**:
  the database is Node's built-in SQLite, and the charts, PDF, Excel and CSV exports are all
  written from scratch. Nothing is downloaded at install time, so there is no supply-chain
  exposure.

## Quick start

```bash
npm run seed-demo   # optional: load a fictional demo company (see below)
npm start           # http://127.0.0.1:3000
npm test            # automated tests (accounting, permissions, security)
```

## GitHub Pages

GitHub Pages can host the frontend files, but it only serves static files. It cannot run this
application's Node.js server or SQLite database. The Pages deployment therefore opens a
login-free, read-only preview with fabricated sample data; it does not save changes or expose
the application database. To use the full application with working accounts and transactions,
run the Node.js application on a server that supports Node.js and SQLite.

The Pages workflow publishes the frontend in `public/` when changes are pushed to `main`.
Select **Settings → Pages → GitHub Actions** to use that deployment. If Pages is still set to
build from the `main` branch, the root `index.html` forwards visitors to the same static preview.
The workflow enables preview mode only in its deployed artifact; running `npm start` continues
to use the normal server-backed application.

On the very first start **without** demo data, a Head Administrator account named `admin`
is created. Its one-time temporary password is printed in the console, or set your own with
`PHA_ADMIN_PASSWORD`. You must choose a new password when you first sign in.

### Configuration (environment variables)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `3000` / `127.0.0.1` | Where the server listens. Keep `127.0.0.1` unless it sits behind HTTPS. |
| `PHA_DATA_DIR` | `./data` | Database, uploaded receipts, backups and the e-mail outbox. |
| `PHA_TLS_CERT` / `PHA_TLS_KEY` | – | Paths to a certificate and key. When set, the server uses HTTPS and the cookies are marked `Secure`. |
| `PHA_ADMIN_PASSWORD` | generated | Initial Head Administrator password (first start only). |

Password-reset links are written to `data/outbox/` as `.eml` files, because no mail server is
configured. Connect your SMTP relay there, or have an administrator issue a temporary password.

## Demo data

`npm run seed-demo` builds "KINGDAWEN Publishing House Ltd (DEMO)". It contains about two years
of realistic activity: print runs, sales across all six channels, receipts, expenses, petty
cash, bank transfers, royalties, depreciation, loans, a closed prior year, budgets and
forecasts, plus four items waiting for approval. All of it is entered through the same
business logic as real data, so the ledger is fully consistent. Every demo record is flagged
**DEMO**.

| Username | Password | Role |
|---|---|---|
| admin | Admin@2026demo | Head Administrator |
| fmanager | Demo@2026pass | Finance Manager (approval limit GHS 50,000) |
| accountant | Demo@2026pass | Accountant |
| cashier | Demo@2026pass | Cashier |
| sales | Demo@2026pass | Sales Officer |
| viewer | Demo@2026pass | Management Viewer |

**Before going live:** sign in as the Head Administrator and use **Settings → Demo data → Remove
all demo data**. A backup is taken first. This keeps your settings, chart of accounts, users
and roles. Then change every password, or deactivate the demo users.

## Modules

Executive dashboard · Chart of accounts (8 groups, publishing-specific) · Sales & revenue
(6 channels) · Customers & receivables (aging, statements) · Expenses (receipts, approval) ·
Suppliers & payables · Petty cash (vouchers, replenishment, counts, variance) · Banking
(multiple accounts, MoMo, transfers, reconciliation) · Inventory & production (print runs,
weighted-average cost, complimentary and damaged copies, COGS, title profitability) · Authors &
royalties (list-price, net-receipts or fixed-amount bases, advances, accruals, statements) ·
Journal & ledger · Budgets, forecasts and three-scenario projections · 20 financial reports
(PDF/Excel/CSV) · Management insights · Users & roles · Audit trail · Settings, periods, backups.

## Accounting controls

* **Double entry.** Every transaction posts a balanced journal entry. Unbalanced entries are refused.
* **Immutability.** Database triggers prevent posted journal lines from being edited or
  deleted. Corrections are made by **reversal**, which creates an equal and opposite entry
  linked to the original.
* **Approval workflow.** Each module can be set to require approval (Settings → Approval
  workflow). Pending items never reach the ledger. Each approver has a monetary limit.
  Optional controls: a second approver above a threshold, and a ban on self-approval.
* **Period control.** Closing a month locks it. Year-end closing posts the result to
  Retained Earnings and opens the next year. Only the Head Administrator can reopen.
* **Duplicate prevention.** Supplier invoice numbers are unique, a warning appears for a
  similar expense on the same day, and the browser sends an idempotency key on submit.
* **Reconciliations built in.** The trial balance and balance sheet check that they balance.
  The cash flow statement checks against the cash ledgers. Inventory, receivables and payables
  reports check against their control accounts.

## Security

* Server-side role-based access control on every API call, per module and per action
  (View/Create/Edit/Approve/Delete/Export/Print). Per-user allow/deny overrides are supported.
* Confidential data scopes (company revenue, profit, bank and cash balances, payroll,
  royalty agreements, supplier payments, budgets, projections, management reports) are
  filtered on the **server**, not just hidden on screen.
* Nobody can change their own role, permissions or approval limit, or grant rights they do
  not hold. At least one active Head Administrator must always exist.
* Passwords are hashed with salted scrypt, with a strength policy. Accounts lock after repeated
  failures. Optional TOTP two-factor authentication works with any authenticator app.
  Temporary passwords must be changed at first sign-in.
* Sessions use HttpOnly, SameSite=Strict cookies. They expire after 15 minutes idle (12 hours
  at most); both limits are configurable. Deactivating a user ends their sessions immediately.
* Protections against cross-site request forgery (a required request header), a strict
  Content-Security-Policy, framing and MIME sniffing. CSV exports are guarded against formula
  injection. Uploaded receipts are checked by content type (PDF/PNG/JPEG/WEBP, up to 5 MB),
  stored under random names and verified by checksum.
* A permanent, hash-chained audit trail that cannot be edited or deleted, even by the Head
  Administrator. Its integrity check appears on the Audit Trail page.
* Automatic daily backups (the last 30 are kept), manual backup, download and checksum-verified
  restore. A safety backup is taken before every restore.

For use beyond a single computer, put the server behind HTTPS (`PHA_TLS_CERT`/`PHA_TLS_KEY`
or a reverse proxy) and keep regular off-site copies of the backups.

## Ghana tax rates: please confirm

The pre-loaded tax rates are a **starting point only**: VAT, withholding tax on goods,
services and royalties, and an exempt rate for books. Ghana's VAT and levies regime (including
the NHIL, GETFund and COVID levies) changes through Finance Acts. Confirm every rate and
treatment with the Ghana Revenue Authority or your tax adviser, then adjust them under
**Settings → Taxes & currencies**.
