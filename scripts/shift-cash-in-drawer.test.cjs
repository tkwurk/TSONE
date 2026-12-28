// Shift Report expected cash = today's cash in the drawer (ReportingWorker.cashInDrawer).
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')

const src = (file) => readFileSync(path.join(__dirname, '..', 'apps-script-source', file), 'utf8')
const plain = (x) => JSON.parse(JSON.stringify(x))

const day = (date, f = {}) => ({ date, cashSales: 0, cashExpenses: 0, cashPurchases: 0, depositsTransfer: 0, depositsQris: 0, totalSales: 0, ...f })

function setup(rows, { businessDate, calendarDate, syncOk = true }) {
  const seen = {}
  const ctx = vm.createContext({
    Logger: { log() {} },
    JSON,
    Math,
    getBusinessDateKey: () => businessDate,
    CashWarehouse: {
      sync: () => ({ ok: syncOk }),
      _dayKey_: () => calendarDate,
      dailyRows: (outlet) => { seen.outlet = outlet; return rows },
    },
  })
  vm.runInContext(src('currency.gs'), ctx, { filename: 'currency.gs' })
  Object.assign(ctx, { outletCurrency_: () => ({ code: 'IDR', decimals: 0, defined: true }), extraCurrenciesOn_: () => false }) // a rupiah outlet
  vm.runInContext(src('reportingWorker.gs'), ctx, { filename: 'reportingWorker.gs' })
  return { R: ctx.ReportingWorker, seen }
}

test('counts only the current day: cash sales − cash expenses − cash purchases − cash deposits', () => {
  const rows = [
    day('2026-12-24', { cashSales: 1500000, cashExpenses: 50000, cashPurchases: 200000, depositsTransfer: 1000000, depositsQris: 900000, totalSales: 2500000 }),
    day('2026-12-23', { cashSales: 9999999 }),
  ]
  const { R, seen } = setup(rows, { businessDate: '2026-12-24', calendarDate: '2026-12-24' })
  const r = plain(R.cashInDrawer('TS3', new Date()))
  assert.equal(seen.outlet, 'TS3')
  assert.deepEqual(r, {
    expected: 250000, cashSales: 1500000, cashExpenses: 50000, cashPurchases: 200000, cashDeposits: 1000000, cashExchanged: 0,
    from: '2026-12-24', to: '2026-12-24', stale: false,
  })
})

test('before the 08:00 cutoff the business day spans yesterday and today', () => {
  const rows = [
    day('2026-12-25', { cashSales: 100000 }), // after midnight
    day('2026-12-24', { cashSales: 500000, cashPurchases: 50000 }),
    day('2026-12-23', { cashSales: 777777 }),
  ]
  const { R } = setup(rows, { businessDate: '2026-12-24', calendarDate: '2026-12-25' })
  const r = plain(R.cashInDrawer('TS3', new Date()))
  assert.equal(r.expected, 550000)
  assert.equal(r.from, '2026-12-24')
  assert.equal(r.to, '2026-12-25')
})

test('no rows today gives 0; a busy sync is reported as stale', () => {
  const { R } = setup([day('2026-12-20', { cashSales: 5 })], { businessDate: '2026-12-24', calendarDate: '2026-12-24', syncOk: false })
  const r = plain(R.cashInDrawer('TS3', new Date()))
  assert.equal(r.expected, 0)
  assert.equal(r.stale, true)
})

test('Sales Summary cash for today equals the Shift Report, and covers only the chosen day', () => {
  const rows = [
    day('2026-12-24', { cashSales: 1500000, cashExpenses: 50000, cashPurchases: 200000, depositsTransfer: 1000000 }),
    day('2026-12-23', { cashSales: 300000, cashPurchases: 100000 }),
  ]
  const { R } = setup(rows, { businessDate: '2026-12-24', calendarDate: '2026-12-24' })
  assert.deepEqual(plain(R.cashForDay('TS3', '2026-12-24')), plain(R.cashInDrawer('TS3', new Date())))
  assert.equal(R.cashForDay('TS3', '2026-12-23').expected, 200000)
})
