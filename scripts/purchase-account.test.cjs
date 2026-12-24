// Purchase history ▸ change a purchase line's account (Inventory Worker).
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')

const src = (file) => readFileSync(path.join(__dirname, '..', 'apps-script-source', file), 'utf8')
const plain = (x) => JSON.parse(JSON.stringify(x))

const HEAD = ['Timestamp', 'Supplier', 'Product Name', 'Product Code', 'Quantity', 'Price', 'Account', 'Outlet', 'Username', 'Purchase ID', 'Payment', 'Is Investment']

function setup({ permission = true, purchases } = {}) {
  const store = {
    Accounts: [['Account', 'Type'], ['Kitchen', 'Expense'], ['Bar', 'Expense'], ['Equipment', 'Investment'], ['BCA', 'Deposit']],
    Purchases: purchases || [
      HEAD,
      ['2026-12-20', 'Acme', 'Oven', 'P1', 1, 5000000, 'Kitchen', 'TS3', 'ana', 'pid-1', 'Cash', ''],
      ['2026-12-21', 'Acme', 'Rice', 'P2', 10, 15000, 'Kitchen', 'TS4', 'ana', 'pid-2', 'Cash', ''],
    ],
  }
  const calls = { rebuild: [], pnl: [], audit: [] }
  const ctx = vm.createContext({
    Logger: { log() {} },
    JSON,
    Math,
    SHEETS: { ACCOUNTS: 'Accounts', PURCHASES: 'Purchases' },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    requirePermission_: (p, perm) => {
      if (!permission) throw new Error('Permission denied: ' + perm)
      calls.perm = perm
      return { username: 'ana', outlet: 'TS3' }
    },
    isInvestmentPurchaseRow_: (row, i) => ['y', 'yes', 'true', '1'].includes(String(row[i] ?? '').trim().toLowerCase()),
    invalidatePnLCache_: (o) => calls.pnl.push(o),
    CashWarehouse: { markForRebuild: (s) => calls.rebuild.push(...s) },
    writeAuditLog_: (...a) => calls.audit.push(a),
    apiOk: (data, code) => ({ success: true, data, code }),
    apiFail: (error, code) => ({ success: false, data: null, error, code }),
  })
  vm.runInContext(src('repo.gs'), ctx, { filename: 'repo.gs' })
  vm.runInContext(src('inventoryWorker.gs'), ctx, { filename: 'inventoryWorker.gs' })
  const colNum = (letters) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1
  ctx.Repo.adapter = {
    getHeaders: (name) => (store[name] ? store[name][0] : []),
    getValues: (range) => {
      const [name, a1] = String(range).split('!')
      const rows = store[name] || []
      if (!a1) return rows.map((r) => r.slice())
      const m = a1.match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/)
      return [rows[Number(m[2]) - 1].slice(colNum(m[1]), colNum(m[3]) + 1)]
    },
    updateValues: (range, values) => {
      const [name, a1] = String(range).split('!')
      const m = a1.match(/^([A-Z]+)(\d+)$/)
      store[name][Number(m[2]) - 1][colNum(m[1])] = values[0][0]
    },
  }
  return { ctx, store, calls }
}

const oven = { rowIndex: 2, purchaseId: 'pid-1', product: 'Oven' }

test('moving an expense line to an Investment account flags it and refreshes the reports', () => {
  const { ctx, store, calls } = setup()
  const r = plain(ctx.InventoryWorker.changePurchaseAccount({ ...oven, account: 'equipment' }, {}))
  assert.equal(r.success, true, r.error)
  assert.equal(r.data.account, 'Equipment') // stored spelling
  assert.equal(r.data.previousAccount, 'Kitchen')
  assert.equal(store.Purchases[1][6], 'Equipment')
  assert.equal(store.Purchases[1][11], 'Y')
  assert.equal(calls.perm, 'purchasing')
  assert.deepEqual(calls.pnl, ['TS3'])
  assert.deepEqual(calls.rebuild, ['PURCHASES'])
  assert.equal(calls.audit[0][1], 'CHANGE_PURCHASE_ACCOUNT')
})

test('moving between expense accounts keeps the flag and does not rebuild Daily Cash', () => {
  const { ctx, store, calls } = setup()
  const r = plain(ctx.InventoryWorker.changePurchaseAccount({ ...oven, account: 'Bar', local: true }, {}))
  assert.equal(r.success, true)
  assert.equal(store.Purchases[1][6], 'Bar')
  assert.equal(store.Purchases[1][11], '')
  assert.equal(calls.perm, 'purchasingLocal')
  assert.deepEqual(calls.rebuild, [])
})

test('moving back from Investment clears the flag; the same account is a no-op', () => {
  const { ctx, store } = setup()
  ctx.InventoryWorker.changePurchaseAccount({ ...oven, account: 'Equipment' }, {})
  ctx.InventoryWorker.changePurchaseAccount({ ...oven, account: 'Kitchen' }, {})
  assert.equal(store.Purchases[1][11], '')
  const r = plain(ctx.InventoryWorker.changePurchaseAccount({ ...oven, account: 'Kitchen' }, {}))
  assert.equal(r.code, 'PURCHASE_ACCOUNT_UNCHANGED')
})

test('adds the Is Investment column when the sheet has none', () => {
  const purchases = [HEAD.slice(0, 11), ['2026-12-20', 'Acme', 'Oven', 'P1', 1, 5000000, 'Kitchen', 'TS3', 'ana', 'pid-1', 'Cash']]
  const { ctx, store } = setup({ purchases })
  const r = plain(ctx.InventoryWorker.changePurchaseAccount({ ...oven, account: 'Equipment' }, {}))
  assert.equal(r.success, true, r.error)
  assert.equal(store.Purchases[0][11], 'Is Investment')
  assert.equal(store.Purchases[1][11], 'Y')
})

test('refuses other outlets, stale rows, non-purchase accounts and missing permission', () => {
  const { ctx, store } = setup()
  const fail = (p) => plain(ctx.InventoryWorker.changePurchaseAccount(p, {}))
  assert.equal(fail({ rowIndex: 3, purchaseId: 'pid-2', product: 'Rice', account: 'Bar' }).code, 'PURCHASE_ACCOUNT_STALE') // TS4 row
  assert.equal(fail({ ...oven, purchaseId: 'pid-9', account: 'Bar' }).code, 'PURCHASE_ACCOUNT_STALE')
  assert.equal(fail({ ...oven, product: 'Toaster', account: 'Bar' }).code, 'PURCHASE_ACCOUNT_STALE')
  assert.equal(fail({ ...oven, account: 'BCA' }).code, 'PURCHASE_ACCOUNT_INVALID') // Deposit type
  assert.equal(fail({ ...oven, account: 'Nope' }).code, 'PURCHASE_ACCOUNT_INVALID')
  assert.equal(fail({ ...oven, rowIndex: 1, account: 'Bar' }).code, 'PURCHASE_ACCOUNT_INVALID') // header row
  assert.equal(store.Purchases[1][6], 'Kitchen')
  assert.equal(store.Purchases[2][6], 'Kitchen')
  const denied = setup({ permission: false })
  assert.throws(() => denied.ctx.InventoryWorker.changePurchaseAccount({ ...oven, account: 'Bar' }, {}), /Permission denied/)
})

test('account options list only Expense and Investment accounts', () => {
  const { ctx } = setup()
  assert.deepEqual(plain(ctx.purchaseAccountOptions_()), [
    { name: 'Kitchen', type: 'Expense' }, { name: 'Bar', type: 'Expense' }, { name: 'Equipment', type: 'Investment' },
  ])
})
