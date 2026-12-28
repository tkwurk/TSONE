// Split and free orders end to end: the real checkout save, cash warehouse, Shift /
// Sales drawer cash, Sales Summary breakdown, Cash position and admin edits, on an
// in-memory spreadsheet.
process.env.TZ = 'Asia/Jakarta' // the Apps Script project's time zone (appsscript.json)
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')

const FILES = ['config.js', 'utils.js', 'accounts.js', 'splitPayments.js', 'currency.gs', 'orders.js', 'cashManagement.js', 'cashDailyReport.js', 'cashWarehouse.js', 'salesReports.js', 'adminOrders.js', 'depositCheck.js', 'spreadsheetAppAdapter.gs', 'repo.gs', 'reportingWorker.gs']
const src = (f) => readFileSync(path.join(__dirname, '..', 'apps-script-source', f), 'utf8')
const plain = (x) => JSON.parse(JSON.stringify(x))
const colNo = (s) => [...s].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0)

class Sheet {
  constructor(name, rows) { this.name = name; this.rows = rows.map((r) => r.slice()); this.maxCols = 12 }
  getName() { return this.name }
  getLastRow() { return this.rows.length }
  getLastColumn() { return Math.max(0, ...this.rows.map((r) => r.length)) }
  getMaxColumns() { return this.maxCols }
  insertColumnAfter() { this.maxCols++ }
  deleteRow(n) { this.rows.splice(n - 1, 1) }
  clearContents() { this.rows = [] }
  getDataRange() { return this.getRange(1, 1, this.getLastRow() || 1, this.getLastColumn() || 1) }
  getRange(r, c, n = 1, w = 1) {
    if (typeof r === 'string') {
      const [, c1, r1, c2, r2] = r.match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d*))?$/)
      return this.getRange(+r1, colNo(c1), (c2 ? (+r2 || this.rows.length) : +r1) - r1 + 1, (c2 ? colNo(c2) : colNo(c1)) - colNo(c1) + 1)
    }
    const get = () => Array.from({ length: n }, (_, i) => Array.from({ length: w }, (_, j) => this.rows[r - 1 + i]?.[c - 1 + j] ?? ''))
    const set = (vals) => vals.forEach((row, i) => row.forEach((v, j) => {
      assert.ok(c + j <= this.maxCols || this.name !== 'Orders', 'write past the last column of the sheet')
      const y = r - 1 + i
      while (this.rows.length <= y) this.rows.push([])
      while (this.rows[y].length < c + j) this.rows[y].push('')
      this.rows[y][c - 1 + j] = v
    }))
    return {
      getValues: get, getValue: () => get()[0][0], setValues: set, setValue: (v) => set([[v]]),
      clearContent: () => { for (let i = 0; i < n; i++) for (let j = 0; j < w; j++) if (this.rows[r - 1 + i]) this.rows[r - 1 + i][c - 1 + j] = '' ; while (this.rows.length && this.rows.at(-1).every((v) => v === '')) this.rows.pop() },
    }
  }
}

function setup({ failColumn = false } = {}) {
  const sheets = {}
  const store = {}
  const ss = {
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => (sheets[n] = new Sheet(n, [])),
    getSpreadsheetTimeZone: () => 'Asia/Jakarta',
  }
  const local = (d) => new Date(d.getTime() + 7 * 3600e3).toISOString()
  const ctx = vm.createContext({
    Date, console: { log() {}, error() {}, warn() {} }, Logger: { log() {} },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, openById: () => ss, flush() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => store[k] ?? null, setProperty() {}, getProperties: () => ({}) }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put() {}, remove() {}, removeAll() {} }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock() {}, releaseLock() {} }), getDocumentLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Session: { getScriptTimeZone: () => 'Asia/Jakarta' },
    Utilities: {
      formatDate: (d, tz, f) => (f === 'yyyy-MM-dd' ? local(d).slice(0, 10) : local(d).slice(0, 19).replace('T', ' ')),
      parseDate: (s) => new Date(s.replace(' ', 'T') + '+07:00'),
    },
  })
  for (const f of FILES) vm.runInContext(src(f), ctx, { filename: f })
  Object.assign(ctx, {
    getGlobalSpreadsheet: () => ss,
    formatTimestampForSheet: (d) => d,
    getUserSessionEnhanced: () => ({ username: 'ani', outlet: 'TS1' }),
    requireAdminOrdersSession_: () => ({}),
    generateProductCode: () => 'P1',
    invalidatePnLCache_: () => {},
    getBusinessDateKey: () => ctx.CashWarehouse._dayKey_(new Date()),
    loadPaymentMethodConfigMap_: () => ({
      cash: { name: 'Cash', autoDeposit: false }, qris: { name: 'QRIS', autoDeposit: true, destinationAccount: 'DANA' },
      voucher: { name: 'Voucher', autoDeposit: false }, free: { name: 'Free', autoDeposit: false },
    }),
    loadAccountTypeByNameMap_: () => ({}),
  })
  if (failColumn) ctx.Repo.ensureColumn = () => { throw new Error('protected') }
  const add = (key, headers) => { const n = ctx.SHEETS[key]; sheets[n] = new Sheet(n, [headers]); return sheets[n] }
  const orders = add('ORDERS', ctx.SHEET_HEADER_ROWS.ORDERS)
  const deposits = add('DEPOSITS', ctx.SHEET_HEADER_ROWS.DEPOSITS)
  const expenses = add('EXPENSES', ctx.SHEET_HEADER_ROWS.EXPENSES)
  add('PURCHASES', ['Timestamp', 'Product', 'Total', 'Payment', 'Outlet'])
  const checkout = (order) => {
    const r = ctx.saveOrder({ deviceId: 'dev', username: 'ani', ...order })
    assert.equal(r.success, true, r.error)
    return r
  }
  /** The same money as every report shows it. */
  const reports = () => {
    ctx.CashWarehouse.markForRebuild(['ORDERS', 'DEPOSITS', 'EXPENSES'])
    const today = ctx.CashWarehouse._dayKey_(new Date())
    const daily = ctx.buildDailyCashReport_((ctx.CashWarehouse.sync(), ctx.CashWarehouse.dailyRows('TS1')))
    const sales = JSON.parse(ctx.getSalesSummaryByDate({ dateString: today, _authContext: { deviceId: 'dev', username: 'ani' } }))
    const position = JSON.parse(ctx.getCashSummary('dev', 'ani'))
    return plain({
      shift: ctx.ReportingWorker.cashInDrawer('TS1').expected, sales: sales.cash.expected, totals: [sales.totalSales, daily.total.totalSales, position.totalSales], daily: daily.total.cashInHand,
      dailyNet: daily.total.net, position: position.cashInHand, byMethod: sales.salesByPaymentMethod, positionCash: position.totalSalesByCash,
    })
  }
  return { ctx, orders, deposits, expenses, checkout, reports }
}

const item = (price, qty = 1) => ({ name: 'Rice', price, qty, category: 'Food' })
const split = (...legs) => legs.map(([method, amount, autoDeposit]) => ({ method, amount, autoDeposit }))
const everyReport = (r, cash) => assert.deepEqual([r.shift, r.sales, r.daily, r.dailyNet, r.position], [cash, cash, cash, cash, cash])

test('split 40k cash + 60k QRIS over two lines: 40k in every report, one QRIS deposit', () => {
  const s = setup()
  s.checkout({ payment: 'cash', items: [item(70000), item(30000)], paymentSplits: split(['Cash', 40000, false], ['QRIS', 60000, true]) })
  assert.equal(s.orders.rows[0][12], 'Split Detail')
  assert.deepEqual(s.orders.rows.slice(1).map((r) => [r[5], r[6], r[12]]), [
    ['Split', 70000, 'Cash=40000; QRIS=30000'], ['Split', 30000, 'QRIS=30000'],
  ])
  assert.deepEqual(s.deposits.rows.slice(1).map((r) => [r[1], r[6]]), [[60000, 'QRIS']])
  const r = s.reports()
  everyReport(r, 40000)
  assert.deepEqual(r.totals, [100000, 100000, 100000]) // total sales keep the full amount
  assert.deepEqual(r.byMethod, { QRIS: 60000, Cash: 40000 })
  assert.equal(r.positionCash, 40000)
})

test('split orders next to normal cash and QRIS orders: normal QRIS sales are not subtracted twice', () => {
  const s = setup()
  s.checkout({ payment: 'Cash', items: [item(25000)] })
  s.checkout({ payment: 'QRIS', autoDeposit: true, items: [item(80000)] })
  s.checkout({ payment: 'cash', items: [item(100000)], paymentSplits: split(['Cash', 40000, false], ['QRIS', 60000, true]) })
  const r = s.reports()
  everyReport(r, 65000)
  assert.deepEqual(r.byMethod, { QRIS: 140000, Cash: 65000 })
  assert.equal(s.orders.rows[1].length, 12) // normal orders are written as before
})

test('a method without auto-deposit in a split is not counted as drawer cash', () => {
  const s = setup()
  s.checkout({ payment: 'cash', items: [item(100000)], paymentSplits: split(['Cash', 70000, false], ['Voucher', 30000, false]) })
  const r = s.reports()
  assert.equal(r.shift, 70000)
  assert.equal(r.sales, 70000)
  assert.deepEqual(r.byMethod, { Voucher: 30000, Cash: 70000 })
})

test('a free order adds no cash anywhere', () => {
  const s = setup()
  s.checkout({ payment: 'Cash', items: [item(100000)] })
  s.checkout({ payment: 'Free', autoDeposit: false, items: [item(50000)] })
  s.expenses.rows.push([new Date(), 50000, 'Discount', 'Free', 'x', 'ani', 'TS1'])
  everyReport(s.reports(), 100000)
})

test('a QRIS discount does not lower cash; a cash expense does', () => {
  const s = setup()
  s.checkout({ payment: 'Cash', items: [item(100000)] })
  s.checkout({ payment: 'QRIS', autoDeposit: true, items: [item(50000)] })
  s.expenses.rows.push([new Date(), 5000, 'Discount', 'QRIS', 'x', 'ani', 'TS1'], [new Date(), 10000, 'Gas', 'Cash', '', 'ani', 'TS1'])
  everyReport(s.reports(), 90000)
})

test('admin quantity edit: the QRIS deposit stays, the difference is cash', () => {
  const s = setup()
  s.checkout({ payment: 'cash', items: [item(50000, 2)], paymentSplits: split(['Cash', 40000, false], ['QRIS', 60000, true]) })
  const r = s.ctx.bulkUpdateOrders({ changes: [{ rowIndex: 2, qty: 3, price: 50000, total: 150000 }] })
  assert.equal(r.success, true, r.error)
  assert.equal(s.deposits.rows[1][1], 60000)
  everyReport(s.reports(), 90000)
})

test('admin can delete a split order line by line; its deposit goes with the last line', () => {
  const s = setup()
  s.checkout({ payment: 'cash', items: [item(70000), item(30000)], paymentSplits: split(['Cash', 40000, false], ['QRIS', 60000, true]) })
  assert.deepEqual(plain(s.ctx.deleteOrderData({ rowIndex: 2 }).depositsToCheck), [])
  assert.deepEqual(s.deposits.rows.slice(1).map((r) => r[1]), [30000]) // the deleted line's 30k QRIS share left
  everyReport(s.reports(), 0)
  assert.equal(s.ctx.deleteOrderData({ rowIndex: 2 }).success, true)
  assert.equal(s.deposits.rows.length, 1)
  // Old partial orders without detail stay protected.
  s.orders.rows.push([new Date(), 'OLD-001', 'Rice', 1, 1000, 'Partial', 1000, 'Food', 'TS1', 'ani', 'P1', 'Food'])
  assert.match(s.ctx.deleteOrderData({ rowIndex: 2 }).error, /partial payment/)
})

test('if the detail column cannot be added the sale is still saved, as Cash like before', () => {
  const s = setup({ failColumn: true })
  s.checkout({ payment: 'cash', items: [item(100000)], paymentSplits: split(['Cash', 40000, false], ['QRIS', 60000, true]) })
  assert.equal(s.orders.rows[1][5], 'cash')
  assert.equal(s.deposits.rows.length, 2)
})

const depositAmounts = (s) => s.deposits.rows.slice(1).map((r) => r[1])
const edit = (s, ...changes) => {
  const r = s.ctx.bulkUpdateOrders({ changes: changes.map(([rowIndex, qty, price]) => ({ rowIndex, qty, price, total: qty * price })) })
  assert.equal(r.success, true, r.error)
  return plain(r.depositsToCheck)
}
const qris = (s, ...items) => s.checkout({ payment: 'QRIS', autoDeposit: true, items })

test('QRIS order with several lines: an edit changes only that line\'s deposit', () => {
  const s = setup()
  qris(s, item(10000), item(20000), item(30000))
  qris(s, item(20000)) // another order with the same amount
  assert.deepEqual(edit(s, [3, 2, 20000]), [])
  assert.deepEqual(depositAmounts(s), [10000, 40000, 30000, 20000])
  everyReport(s.reports(), 0)
})

test('several lines edited in one save, equal amounts, and a price set to 0', () => {
  const s = setup()
  qris(s, item(10000), item(10000), item(20000))
  assert.deepEqual(edit(s, [2, 2, 10000], [3, 3, 10000], [4, 1, 0]), [])
  assert.deepEqual(depositAmounts(s), [20000, 30000, 0])
  everyReport(s.reports(), 0)
})

test('one old deposit for the whole order moves by the difference', () => {
  const s = setup()
  qris(s, item(10000), item(20000))
  s.deposits.rows.splice(2, 1)
  s.deposits.rows[1][1] = 30000
  assert.deepEqual(edit(s, [2, 2, 10000], [3, 2, 20000]), [])
  assert.deepEqual(depositAmounts(s), [60000])
})

test('a deposit that matches no line is left alone and reported', () => {
  const s = setup()
  qris(s, item(10000), item(20000))
  s.deposits.rows[1][1] = 77 // already wrong, e.g. from the old bug
  assert.deepEqual(edit(s, [2, 2, 10000]), [s.orders.rows[1][1]])
  assert.deepEqual(depositAmounts(s), [77, 20000])
})

test('cash and free orders have no deposit: nothing changes, nothing to check', () => {
  const s = setup()
  s.checkout({ payment: 'Cash', items: [item(10000)] })
  s.checkout({ payment: 'Free', autoDeposit: false, items: [item(10000)] })
  assert.deepEqual(edit(s, [2, 2, 10000], [3, 2, 10000]), [])
  assert.deepEqual(depositAmounts(s), [])
})

const del = (s, rowIndex) => {
  const r = s.ctx.deleteOrderData({ rowIndex })
  assert.equal(r.success, true, r.error)
  return plain(r.depositsToCheck)
}

test('deleting one line of a QRIS order removes only that line\'s deposit', () => {
  const s = setup()
  qris(s, item(10000), item(20000), item(30000))
  qris(s, item(20000))
  assert.deepEqual(del(s, 3), [])
  assert.deepEqual(depositAmounts(s), [10000, 30000, 20000])
  everyReport(s.reports(), 0)
  assert.deepEqual(edit(s, [3, 2, 30000]), []) // a remaining line can still be edited
  assert.deepEqual(depositAmounts(s), [10000, 60000, 20000])
  del(s, 2); del(s, 2)
  assert.deepEqual(depositAmounts(s), [20000]) // the other order is untouched
})

test('deleting a line: unmatched deposits are reported, cash and free orders need nothing', () => {
  const s = setup()
  qris(s, item(10000), item(20000))
  s.deposits.rows[1][1] = 77
  const number = s.orders.rows[1][1]
  assert.deepEqual(del(s, 2), [number])
  assert.deepEqual(depositAmounts(s), [77, 20000])
  const c = setup()
  c.checkout({ payment: 'Cash', items: [item(1000), item(2000)] })
  c.checkout({ payment: 'Free', autoDeposit: false, items: [item(1000), item(2000)] })
  assert.deepEqual([del(c, 4), del(c, 2)], [[], []])
})

test('deposit check: lists only orders whose deposits are wrong, and writes nothing', () => {
  const s = setup()
  qris(s, item(10000), item(20000)) // fine
  qris(s, item(10000), item(20000), item(30000)) // hit by the old bug
  for (const i of [3, 4, 5]) s.deposits.rows[i][1] = 40000
  s.orders.rows[4][6] = 40000
  s.checkout({ payment: 'Cash', items: [item(5000)] })
  s.checkout({ payment: 'Free', autoDeposit: false, items: [item(5000)] })
  s.checkout({ payment: 'cash', items: [item(100000)], paymentSplits: split(['Cash', 40000, false], ['QRIS', 60000, true]) })
  s.checkout({ payment: 'cash', items: [item(100000)], paymentSplits: split(['Cash', 40000, false], ['QRIS', 60000, true]) })
  s.orders.rows.at(-1)[5] = 'cash'; s.orders.rows.at(-1)[12] = '' // split saved the old way
  qris(s, item(7000)); s.deposits.rows.pop() // deposit missing
  qris(s, item(9000)); s.orders.rows.pop() // order gone, deposit left
  s.deposits.rows.push([new Date(), 500000, 'BCA', 'setor tunai', 'ani', 'TS1', 'Cash Deposit'])
  s.ctx.getGlobalSpreadsheet().getName = () => 'TS1'
  const before = JSON.stringify([s.orders.rows, s.deposits.rows])
  const r = plain(s.ctx.checkOrderDeposits())
  assert.equal(JSON.stringify([s.orders.rows, s.deposits.rows]), before)
  assert.equal(r.oldSplits, 1)
  assert.deepEqual(r.issues.map((i) => [i.type, i.expected, i.deposited]).sort(), [['no deposit', 7000, 0], ['order deleted', 0, 9000], ['too high', 80000, 120000]])
  assert.deepEqual(r.issues.find((i) => i.type === 'too high').depositRows, [4, 5, 6])
})
