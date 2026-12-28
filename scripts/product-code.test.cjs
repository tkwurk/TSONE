// Admin ▸ Products: PRODUCTCODE is generated on the server; clients cannot set it.
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')

const src = readFileSync(path.join(__dirname, '..', 'apps-script-source', 'serverSecurity.js'), 'utf8')

function setup(rows = [['PRODUCTCODE', 'NAME', 'CATEGORY', 'TYPE', 'ACTIVE']]) {
  const sheet = {
    rows,
    getDataRange: () => ({ getValues: () => sheet.rows.map((r) => r.slice()) }),
    appendRow: (r) => sheet.rows.push(r),
  }
  const audit = []
  const ctx = vm.createContext({
    Logger: { log() {} },
    JSON,
    SHEETS: { PRODUCTS: 'Products' },
    requireAdmin_: () => ({ username: 'boss', outlet: 'TS3' }),
    getGlobalSpreadsheet: () => ({ getSheetByName: () => sheet }),
    writeAuditLog_: (...a) => audit.push(a),
    apiOk: (data, code) => ({ success: true, data, code }),
    apiFail: (error, code) => ({ success: false, error, code }),
  })
  vm.runInContext(readFileSync(path.join(__dirname, '..', 'apps-script-source', 'currency.gs'), 'utf8'), ctx, { filename: 'currency.gs' })
  Object.assign(ctx, { outletCurrency_: () => ({ code: 'IDR', decimals: 0, defined: true }), extraCurrenciesOn_: () => false }) // a rupiah outlet
  vm.runInContext(src, ctx, { filename: 'serverSecurity.js' })
  return { ctx, sheet, audit }
}

test('the code is generated from category + name; a client-sent code is ignored', () => {
  const { ctx, sheet } = setup()
  const r = ctx.saveProductSecure({ product: { PRODUCTCODE: 'HACKED', 'Product Code': 'X', NAME: 'Iced tea', CATEGORY: 'Drinks', TYPE: 'Sell' } })
  assert.equal(r.success, true, r.error)
  assert.equal(r.data.productCode, 'DRINKS_ICED_TEA')
  assert.deepEqual(sheet.rows[1], ['DRINKS_ICED_TEA', 'Iced tea', 'Drinks', 'Sell', 'Y'])
})

test('falls back to TYPE when there is no category', () => {
  const { ctx } = setup()
  assert.equal(ctx.saveProductSecure({ product: { NAME: 'Gas 12kg', TYPE: 'Buy' } }).data.productCode, 'BUY_GAS_12KG')
})

test('same name, category and type is a duplicate; another type may share the code', () => {
  const { ctx } = setup()
  ctx.saveProductSecure({ product: { NAME: 'Rice', CATEGORY: 'Food', TYPE: 'Sell' } })
  assert.equal(ctx.saveProductSecure({ product: { NAME: 'rice', CATEGORY: 'food', TYPE: 'Sell' } }).code, 'PRODUCT_DUPLICATE')
  assert.equal(ctx.saveProductSecure({ product: { NAME: 'Rice', CATEGORY: 'Food', TYPE: 'Buy' } }).success, true)
})

test('a name is required and must contain letters or numbers', () => {
  const { ctx, sheet } = setup()
  assert.equal(ctx.saveProductSecure({ product: { NAME: '  ', CATEGORY: 'Food' } }).code, 'PRODUCT_INVALID')
  assert.equal(ctx.saveProductSecure({ product: { NAME: '***', CATEGORY: 'Food' } }).code, 'PRODUCT_INVALID')
  assert.equal(sheet.rows.length, 1)
})
