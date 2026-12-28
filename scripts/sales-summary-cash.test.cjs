// Sales Summary takes cash in hand / cash purchases from ReportingWorker.cashForDay
// (same as the Shift Report) and never reads the Purchases sheet itself.
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')

const source = readFileSync(path.join(__dirname, '..', 'apps-script-source', 'salesReports.js'), 'utf8')
const rows = [
  ['Timestamp', 'Order Number', 'Product', 'Qty', 'Price', 'Total', 'Category', 'Payment', 'Outlet'],
  [new Date('2026-12-27T10:00:00+07:00'), '271226-0001-001', 'Rice', 1, 100000, 100000, 'Food', 'Cash', 'TS1'],
]
const orders = {
  getName: () => 'Orders',
  getLastRow: () => rows.length,
  getLastColumn: () => rows[0].length,
  getRange: (r, c, n, w) => ({ getValues: () => rows.slice(r - 1, r - 1 + n).map((x) => x.slice(c - 1, c - 1 + w)) }),
}

function run(cashForDay) {
  const opened = []
  const ctx = vm.createContext({
    Date,
    console,
    Logger: { log() {} },
    SHEETS: { ORDERS: 'Orders', PURCHASES: 'Purchases', DEPOSITS: 'Deposits', EXPENSES: 'Expenses', MISSED_ORDERS: 'Missed' },
    getGlobalSpreadsheet: () => ({ getSheetByName: (n) => { opened.push(n); return n === 'Orders' ? orders : null } }),
    getUserSessionEnhanced: () => ({ username: 'ani', outlet: 'TS1' }),
    getAppDateKey_: () => '2026-12-27',
    Utilities: { parseDate: (s) => new Date(s.replace(' ', 'T') + '+07:00') },
    isCashLikePaymentMethodName_: (p) => p === 'cash',
    isPartialPaymentLabel_: () => false,
    ReportingWorker: { cashForDay },
  })
  vm.runInContext(readFileSync(path.join(__dirname, '..', 'apps-script-source', 'splitPayments.js'), 'utf8'), ctx, { filename: 'splitPayments.js' })
  vm.runInContext(readFileSync(path.join(__dirname, '..', 'apps-script-source', 'currency.gs'), 'utf8'), ctx, { filename: 'currency.gs' })
  Object.assign(ctx, { outletCurrency_: () => ({ code: 'IDR', decimals: 0, defined: true }), extraCurrenciesOn_: () => false }) // a rupiah outlet
  vm.runInContext(source, ctx, { filename: 'salesReports.js' })
  const auth = { deviceId: 'dev', username: 'ani' }
  return { r: JSON.parse(ctx.getSalesSummaryByDate({ dateString: '2026-12-27', _authContext: auth })), opened }
}

test('uses the shared drawer cash for the outlet and day, without opening Purchases', () => {
  const calls = []
  const cash = { expected: 75000, cashPurchases: 20000 }
  const { r, opened } = run((...args) => { calls.push(args); return cash })
  assert.deepEqual(calls.map((c) => c.slice(0, 3)), [['TS1', '2026-12-27', '']])
  assert.deepEqual(r.cash, cash)
  assert.equal(r.cashPurchases, 20000) // still read by older app versions
  assert.equal(r.totalSales, 100000)
  assert.equal(opened.includes('Purchases'), false)
})

test('a failure is reported as unavailable, not as zero cash, and sales still load', () => {
  const { r } = run(() => { throw new Error('boom') })
  assert.equal(r.cash, null)
  assert.equal(r.totalSales, 100000)
})
