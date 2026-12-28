// Sales Summary ▸ Lines: change a today's Cash order to another payment method (Sales Worker).
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')

const src = (file) => readFileSync(path.join(__dirname, '..', 'apps-script-source', file), 'utf8')
const plain = (x) => JSON.parse(JSON.stringify(x))

const ORDERS = ['Timestamp', 'Order Number', 'Product Name', 'Quantity', 'Price', 'Payment', 'Total', 'Category', 'Outlet', 'Username', 'Product Code', 'NavCategory']
const TODAY = '2026-12-25T10:00:00+07:00'
const YESTERDAY = '2026-12-24T10:00:00+07:00'
const line = (num, total, { when = TODAY, pay = 'Cash', outlet = 'TS3' } = {}) =>
  [when, num, 'Item ' + num, 1, total, pay, total, 'Food', outlet, 'ani', 'C' + num, 'Food']

function setup({ orders, expenses, permission = true } = {}) {
  const store = {
    Orders: [ORDERS, ...(orders || [
      line('251225-0001-001', 20000),
      line('251225-0001-002', 15000),
      line('251225-0002-001', 9000),
      line('251225-0003-001', 5000, { pay: 'QRIS' }),
      line('251224-0009-001', 7000, { when: YESTERDAY }),
      line('251225-0004-001', 8000, { outlet: 'TS4' }),
    ])],
    Deposits: [['Date', 'Amount', 'Account', 'Note', 'Username', 'Outlet', 'PaymentMethod']],
    Expenses: [['Date', 'Amount', 'Account', 'Payment', 'Note', 'Username', 'Outlet'], ...(expenses || [])],
  }
  const calls = { rebuild: [], pnl: [], audit: [] }
  const cfg = {
    cash: { name: 'Cash', autoDeposit: false },
    qris: { name: 'QRIS', destinationAccount: 'BCA', autoDeposit: true },
    gofood: { name: 'GoFood', autoDeposit: false },
    free: { name: 'Free', autoDeposit: false },
  }
  const colNum = (letters) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1
  const ctx = vm.createContext({
    Logger: { log() {} },
    JSON,
    Math,
    SHEETS: { ORDERS: 'Orders', DEPOSITS: 'Deposits', EXPENSES: 'Expenses' },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    requirePermission_: (p, perm) => {
      if (!permission) throw new Error('Permission denied: ' + perm)
      calls.perm = perm
      return { username: 'ani', outlet: 'TS3' }
    },
    loadPaymentMethodConfigMap_: () => cfg,
    isCashLikePaymentMethodName_: (m) => ['cash', 'tunai'].includes(String(m).trim().toLowerCase()),
    isCheckoutOnlyPaymentMethodName_: (m) => ['partial', 'split'].includes(String(m).trim().toLowerCase()),
    paymentMethodHasAutoDeposit_: (m, c) => !!(c[String(m).toLowerCase()] || {}).autoDeposit,
    canonicalPaymentMethodName_: (m, c) => (c[String(m).toLowerCase()] || {}).name || m,
    depositAccountForMethod_: (m, d, c) => d || (c[String(m).toLowerCase()] || {}).destinationAccount || m,
    getAppDateKey_: (d) => new Date(new Date(d).getTime() + 7 * 3600e3).toISOString().slice(0, 10),
    parseSheetDate_: (v) => (v ? new Date(v) : null),
    outletRowMatchesUser_: (row, user) => !row || String(row).toUpperCase() === String(user).toUpperCase(),
    invalidatePnLCache_: (o) => calls.pnl.push(o),
    CashWarehouse: { markForRebuild: (s) => calls.rebuild.push(...s) },
    writeAuditLog_: (...a) => calls.audit.push(a),
    apiOk: (data, code) => ({ success: true, data, code }),
    apiFail: (error, code) => ({ success: false, error, code }),
    Date: class extends Date { constructor(...a) { super(...(a.length ? a : [TODAY])) } },
  })
  vm.runInContext(src('repo.gs'), ctx, { filename: 'repo.gs' })
  vm.runInContext(src('currency.gs'), ctx, { filename: 'currency.gs' })
  Object.assign(ctx, { outletCurrency_: () => ({ code: 'IDR', decimals: 0, defined: true }), extraCurrenciesOn_: () => false }) // a rupiah outlet
  vm.runInContext(src('salesWorker.gs'), ctx, { filename: 'salesWorker.gs' })
  ctx.Repo.adapter = {
    getHeaders: (name) => (store[name] ? store[name][0] : []),
    getValues: (range) => {
      const [name, a1] = String(range).split('!')
      const rows = store[name] || []
      if (!a1) return rows.map((r) => r.slice())
      const m = a1.match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/)
      const out = []
      for (let r = Number(m[2]); r <= Number(m[4]); r++) out.push((rows[r - 1] || []).slice(colNum(m[1]), colNum(m[3]) + 1))
      return out
    },
    updateValues: (range, values) => {
      const [name, a1] = String(range).split('!')
      const m = a1.match(/^([A-Z]+)(\d+)$/)
      store[name][Number(m[2]) - 1][colNum(m[1])] = values[0][0]
    },
    appendRows: (name, rows) => store[name].push(...rows.map((r) => r.slice())),
  }
  return { W: ctx.SalesWorker, store, calls }
}

test('Cash → QRIS switches every line of the order and adds one deposit per line', () => {
  const { W, store, calls } = setup()
  const r = plain(W.changeOrderPayment({ rowIndex: 3, orderNumber: '251225-0001-002', method: 'qris' }, {}))
  assert.equal(r.success, true, r.error)
  assert.equal(r.data.method, 'QRIS')
  assert.equal(r.data.lines, 2)
  assert.equal(r.data.total, 35000)
  assert.equal(store.Orders[1][5], 'QRIS')
  assert.equal(store.Orders[2][5], 'QRIS')
  assert.equal(store.Orders[3][5], 'Cash') // other order untouched
  assert.deepEqual(store.Deposits.slice(1).map((d) => [d[1], d[2], d[3], d[5], d[6]]), [
    [20000, 'BCA', '251225-0001-001, 251225-0001-002', 'TS3', 'QRIS'],
    [15000, 'BCA', '251225-0001-001, 251225-0001-002', 'TS3', 'QRIS'],
  ])
  assert.equal(calls.perm, 'salesSummary')
  assert.deepEqual(calls.rebuild, ['ORDERS', 'DEPOSITS', 'EXPENSES'])
  assert.deepEqual(calls.pnl, ['TS3'])
  assert.equal(calls.audit[0][1], 'CHANGE_ORDER_PAYMENT')
})

test('a method without auto-deposit changes the order only; the Discount expense follows', () => {
  const expenses = [['2026-12-25', 2000, 'Discount', 'Cash', '251225-0002', 'ani', 'TS3'], ['2026-12-25', 500, 'Gas', 'Cash', 'x', 'ani', 'TS3']]
  const { W, store } = setup({ expenses })
  const r = plain(W.changeOrderPayment({ rowIndex: 4, orderNumber: '251225-0002-001', method: 'GoFood' }, {}))
  assert.equal(r.success, true, r.error)
  assert.equal(store.Orders[3][5], 'GoFood')
  assert.equal(store.Deposits.length, 1)
  assert.equal(r.data.discountMoved, true)
  assert.equal(store.Expenses[1][3], 'GoFood')
  assert.equal(store.Expenses[2][3], 'Cash')
})

test('refuses non-cash orders, other days, other outlets, stale rows and invalid methods', () => {
  const { W, store } = setup()
  const fail = (p) => plain(W.changeOrderPayment(p, {})).code
  assert.equal(fail({ rowIndex: 5, orderNumber: '251225-0003-001', method: 'GoFood' }), 'ORDER_PAYMENT_NOT_CASH')
  assert.equal(fail({ rowIndex: 6, orderNumber: '251224-0009-001', method: 'QRIS' }), 'ORDER_PAYMENT_NOT_TODAY')
  assert.equal(fail({ rowIndex: 7, orderNumber: '251225-0004-001', method: 'QRIS' }), 'ORDER_PAYMENT_FORBIDDEN')
  assert.equal(fail({ rowIndex: 2, orderNumber: '251225-0002-001', method: 'QRIS' }), 'ORDER_PAYMENT_STALE')
  assert.equal(fail({ rowIndex: 99, orderNumber: '251225-0002-001', method: 'QRIS' }), 'ORDER_PAYMENT_STALE')
  for (const method of ['Cash', 'Free', 'Partial', 'Bitcoin', '']) {
    assert.equal(fail({ rowIndex: 4, orderNumber: '251225-0002-001', method }), 'ORDER_PAYMENT_INVALID', method)
  }
  assert.deepEqual(store.Orders.slice(1).map((r) => r[5]), ['Cash', 'Cash', 'Cash', 'QRIS', 'Cash', 'Cash'])
  assert.equal(store.Deposits.length, 1)
  const denied = setup({ permission: false })
  assert.throws(() => denied.W.changeOrderPayment({ rowIndex: 4, orderNumber: '251225-0002-001', method: 'QRIS' }, {}), /Permission denied/)
})

test('changing the same order twice is refused (it is no longer Cash)', () => {
  const { W, store } = setup()
  assert.equal(W.changeOrderPayment({ rowIndex: 2, orderNumber: '251225-0001-001', method: 'QRIS' }, {}).success, true)
  assert.equal(W.changeOrderPayment({ rowIndex: 2, orderNumber: '251225-0001-001', method: 'QRIS' }, {}).code, 'ORDER_PAYMENT_NOT_CASH')
  assert.equal(store.Deposits.length, 3) // no duplicate deposits
})
