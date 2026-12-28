# TS4 — Architecture (authoritative)

**This file is the source of truth for how TS4 is built. Respect it on every task.**
Do **not** rediscover, re-derive, or "correct" the architecture toward a different
design. If existing code conflicts with these rules, the **code** is wrong — flag it
and ask, do not silently redesign. Propose architecture changes to the user
explicitly; never refactor across these boundaries on your own initiative.

## System shape — three layers, two seams

```
Client (PWA: Vite + React + TS)       → iOS · Android · Web, one codebase, $0
        │  SEAM 1: one JSON API contract
Backend (Apps Script Web App)         → doPost router → Orchestrator → Workers
        │  SEAM 2: Data Access Layer (Repo + adapter)
Data (Google Sheets today)            → swappable for Firestore / Postgres later
```

- **Seam 1 (JSON API):** lets us add platforms or replace the client without touching logic.
- **Seam 2 (Data Access Layer):** lets us migrate the database by writing ONE new adapter; business logic stays untouched.

## Hard rules

### MUST
- All client↔backend traffic goes through **one** JSON API: `POST /exec` with body
  `{ eventType, payload, ctx }`, returning the existing `apiOk` / `apiFail` envelope.
- **Business logic, permissions, validation, and all data writes live in Apps Script only.**
- All database reads/writes go through the **`Repo` / adapter layer** — never
  `SpreadsheetApp` (or raw sheet access) directly inside workers.
- Web App is deployed **Execute as: the owner (me)**, so the script reaches the
  spreadsheet with the owner's access and **end users never get direct access to
  the Sheet**. The data path requires no Google Cloud project and keeps the app free.
  **Approved exception (push only):** one free Firebase project is used for
  Firebase Cloud Messaging push notifications — nothing else. Its service-account
  key lives only in each outlet's Script Property `FIREBASE_SERVICE_ACCOUNT`; the
  client gets only the public web config (`VITE_FIREBASE_CONFIG`,
  `VITE_FIREBASE_VAPID_KEY`). Without them push is off and the app falls back to
  in-app notifications while it is open.
  (Future option for per-user concurrency: deploy *execute as user accessing* and
  switch the data layer to the service-account adapter — see `SheetsAdapter` /
  `serviceAccount.gs`. Not active today.)
- Keep calls **coarse-grained**: one `doPost` per business action (checkout,
  report) — never one call per field.
- Wrap only the critical write (order number, stock ledger) in `LockService`,
  with the smallest possible lock window.

### MUST NOT
- **MUST NOT** call the Google Sheets API directly from the client/browser. The
  direct-write path in `src/services/google/sheets.ts` is **deprecated** — do not
  extend or reintroduce it.
- **MUST NOT** put business logic, pricing, permissions, or reconciliation in the client.
- Purchasing History may filter already-authorized rows locally and sum their
  existing line totals for display only. These derived totals are not
  authoritative and must never be used for writes, pricing, or reconciliation.
- **MUST NOT** put business logic in the **Orchestrator** (routing / workflow
  state / logging only).
- **MUST NOT** bypass `Repo` to touch `SpreadsheetApp` inside a worker.
- **MUST NOT** reintroduce server-rendered HTML UI or `google.script.run` as the
  application UI.

## Agent responsibility matrix

| Agent | Owns | MUST NOT do |
|---|---|---|
| Orchestrator | Routing, workflow state, logging decisions | Business logic, data writes |
| Sales Worker | Checkout/transaction persistence (delegates to `saveOrderSecure`); switching a today's Cash order to another payment method (with its auto-deposits and discount expense) | Stock, reporting, validation |
| Inventory Worker | Stock ledger + restock; the supplier list (`Suppliers`: contact details, active flag) that feeds the product form; moving a purchase line to another Expense/Investment account | Sales pricing, reporting |
| Reporting Worker | Report/summary generation; derived report tables kept incrementally (`DailyCashWarehouse`, `WarehouseState` — see `cashWarehouse.js`) | Writing transactional data |
| Shift Worker | Shift handover reports (`ShiftReports`): expected vs counted cash, kitchen confirmation; cash exchanged for another currency (`CashExchanges`) | Stock, sales, pricing |
| Setup Worker | New-outlet spreadsheet creation (admin only) via `Repo.createStore`: tabs, header rows, starter admin/payment methods/accounts; the outlet registry (`OutletRegistry`); the outlet's fixed main currency and time zone (`OutletSettings`, read-only after creation) and its list of extra currencies | Touching the current outlet's data, binding scripts or deploying |
| Notification Worker | Push subscriptions (`PushSubscriptions`) and push delivery via FCM | Deciding business events; must never throw into the caller |
| Reflection Agent | Validation, compliance, reconciliation | Mutating business data |
| Error Handler | Logging, retry, alerting | Business decisions |

Time-driven triggers and email (e.g. `cookingAlerts.gs`) **stay in Apps Script** —
they cannot move to the client.

## Routing events

New capability = a new `eventType` routed by the Orchestrator to a Worker that
calls `Repo`. Known events include `checkout.completed`, `stock.updated`,
`stock.report.requested`, `stock.history.status.requested`,
`stock.history.schedule.requested`, `consumption.closing.requested`,
`consumption.recorded`, `consumption.history.requested`, `shift.report.requested`, `shift.report.submitted`, `shift.history.requested`, `cash.exchanged`, `cash.exchange.history.requested`,
`push.subscribed`, `push.unsubscribed`, `push.test.requested`,
`cooking.audit.requested`, `cash.daily.requested`,
`report.requested`, `purchase.recorded`, `outlet.setup.requested`,
`outlet.registry.requested`, `outlet.registered`, `outlet.settings.requested`, `outlet.currencies.changed`, `supplier.list.requested`,
`supplier.saved`, `purchase.account.changed`, and `order.payment.changed`.
Keep the `// Copilot:` intent comment above each worker method.

## Shared context object

```js
ctx = { username, outlet, deviceId, requestId, eventType };
```
Server resolves the real caller via `Session.getActiveUser().getEmail()`, looks
them up in the People/roles sheet, and enforces `requirePermission_` before acting.

## Quotas to respect (execute-as-user)
- Per-user pool of **30 simultaneous executions**; **6-minute** runtime cap per execution.
- Switching transport (`google.script.run` → `doPost`) does **not** add quota — the
  risks are call granularity and concurrency. Keep calls coarse and locks short.

## Seam 1 — JSON API

- Backend: `apps-script-source/apiRouter.gs` exposes `doPost(e)` — the single
  external entry point. It parses `{ eventType, payload }` and delegates to
  `Orchestrator.routeEvent`; **no business logic**. It also dispatches `health`
  and the `auth.login` / `auth.logout` events to the existing
  `authenticateUserClean` / `logoutUser` functions. The legacy HTML UI has been
  removed; `doGet` (`code.js`) only returns a plain-text status line.
- Client: `src/services/api/` (`callApi(eventType, payload, auth)` + typed `api.*`
  wrappers). Posts `text/plain` to skip the CORS preflight; returns the
  `apiOk`/`apiFail` envelope. The URL is the selected outlet's (see below).
  Operator login lives in `src/features/auth/` and supplies the `_authContext`.

## Multi-outlet deployment

- **One outlet = one Google Sheet + its own bound Apps Script project**, all
  running the **same** `apps-script-source/` code. Outlets share no data.
- Each script finds its sheet via its own Script Property `SPREADSHEET_ID`.
  Sheet IDs never appear in the repo or the client.
- The shared TS3 script ID and Web App deployment ID are committed in
  `outlets.local.json` and `apps-script-source/.clasp.json` so both developers
  deploy the same project. Sheet IDs and service-account keys stay out of the repo.
- Deploy the backend with `npm run deploy /all` (every outlet) or
  `npm run deploy TS1` (one outlet) — `scripts/deploy-apps-script.mjs` pushes
  the code and updates the existing deployment so each `/exec` URL stays fixed.
- Client: `src/services/api/outlets.ts` reads `VITE_OUTLETS`
  (`[{ name, url }]`, GitHub repository **secret** in CI; derived from
  `outlets.local.json` in local dev). The login screen picks the outlet;
  `apiConfig.appsScriptUrl` resolves to it, and a session is only valid for
  the outlet it was created on. The URLs are visible in the built JS, which is
  expected: security comes from server-side auth + execute-as-owner.
- **Outlet registry:** new outlets are added at runtime, not in config files.
  The `OutletRegistry` tab on the registry outlet (`VITE_REGISTRY_OUTLET`,
  default the first built-in outlet = TS3) lists `{ name, scriptId,
  deploymentId, url }`. `outlet.registry.requested` is public (read before
  sign-in); `outlet.registered` is admin-only and must be sent while signed in
  to the registry outlet. The client merges built-in `VITE_OUTLETS` with the
  registry (cached in localStorage); `npm run deploy` merges
  `outlets.local.json` with it. A new outlet's first code push is
  `npm run deploy <NAME> script=<scriptId> timezone=<zone>`, then register it in Admin ▸ New outlet.

## Main currency
- Each outlet has **one main currency**, chosen in the new-outlet wizard and stored
  in its `OutletSettings` tab (`MAIN_CURRENCY`). It **MUST NOT** be changed after the
  outlet is created: no event writes it, because every saved amount is in it.
  Outlets without the tab use rupiah (IDR).
- Server: `currency.gs` owns it. Round amounts with `roundMoney_` and compute line
  totals with `moneyLineTotal_`, never `Math.round`.
- Client: `src/lib/currency.ts` (`roundMoney`, `lineTotal`, `cleanSum`) and
  `useI18n()` (`fmtMoney`, `fmtAmount`, `moneySymbol`). Never hard-code "Rp", 1000
  steps or whole-number amounts. The currency loads before any amount is shown.

### Extra currencies
- Available at every outlet (`EXTRA_CURRENCIES_READY` in `currency.gs`), used only where
  an admin lists some. An outlet that lists none **MUST** keep saving the same rows and
  showing the same figures and screens as without the feature. Every new cash count,
  report or email MUST keep currencies apart.
- An admin lists extra currencies (`EXTRA_CURRENCIES` in `OutletSettings`); a product may
  be priced in one (`Products.CURRENCY`). Money rows carry a `Currency` column
  (`withCurrency_`). Blank always means the main currency.
- There is **no exchange rate**: never convert, and never add amounts in different
  currencies (`sumByCurrency`, `fmtTotals` on the client).
- Sales summary (`getSalesSummaryByDate`), P&L (`getPnLBundle`), Cash position
  (`getCashSummary`) and Daily cash (`cash.daily.requested`) return the main currency
  on top and the others in `currencies`; `DailyCashWarehouse` has one row per
  day, outlet and currency. Shift handover counts each currency
  separately (`ShiftReports.Other Cash`, JSON).
- One purchase (expense or investment) = one currency, chosen when it is entered. A
  product priced in another currency needs its price typed; it is never converted.
- Changing notes into another currency (Deposits ▸ Exchange cash, `CashExchanges`) saves both
  amounts as counted, never a rate. `cashExchangeMoves_` adds them to every cash-in-hand figure.
- One order = one currency. A mixed cart is paid and saved as one order per currency.
  The server decides the currency from the product (`resolveOrderCurrency_`).

## Dates & timezone (client rule)
Each outlet has **one time zone**, chosen in the new-outlet wizard and stored in
`OutletSettings` (`TIME_ZONE`). It **MUST NOT** be changed after the outlet is
created: it decides which business day every row belongs to. Outlets without it use
Asia/Jakarta.
- Server date code uses the script's and the spreadsheet's zone, so both must be the
  outlet's: the wizard creates the spreadsheet in it, and `npm run deploy` writes it
  into the manifest of that outlet's own copy of the code (`.clasp-outlets/<name>/`).
  `apps-script-source/appsscript.json` holds only the default. Never push that folder
  with plain `clasp push`: it would reset the outlet to Jakarta time.
- `health` reports the defined, script and spreadsheet zones (`outletClock.gs`).

Devices may be elsewhere. On the client, ALWAYS use
`src/lib/dates.ts` (`localDate`, `localDateTime`, `addDays`, `fmtDateTime`,
`fmtDateOnly`, `fmtTimeOnly`) for date-picker defaults, business dates sent to
the server, and displayed timestamps. Never use `toISOString().slice(0,10)`
(UTC) or `toLocaleString()` without a timezone (device zone) for business data.
Full ISO instants (e.g. `submittedAt`) are fine as-is.

## Data Access Layer (Seam 2)
Implemented in `apps-script-source/`: `repo.gs` (facade — workers call this),
`spreadsheetAppAdapter.gs` (**default** adapter, Option C: execute-as-owner,
free), plus `sheetsAdapter.gs` + `serviceAccount.gs` (Option B: service-account
REST, available for future per-user concurrency). Workers MUST use `Repo`; only
an adapter knows the store is Sheets. `Repo.createStore` creates a new, separate
store (a new outlet's spreadsheet); only the Setup Worker uses it. Swap stores by setting `Repo.adapter`.
Setup + migration: [apps-script-source/DATA_ACCESS_LAYER.md](apps-script-source/DATA_ACCESS_LAYER.md).

## Reference docs (read before large changes)
- [apps-script-source/DATA_ACCESS_LAYER.md](apps-script-source/DATA_ACCESS_LAYER.md)
- [apps-script-source/ORCHESTRATOR_ARCHITECTURE.md](apps-script-source/ORCHESTRATOR_ARCHITECTURE.md)
- [apps-script-source/AGENT_GUIDE.md](apps-script-source/AGENT_GUIDE.md)
- [src/features/README.md](src/features/README.md) · [README.md](README.md)
