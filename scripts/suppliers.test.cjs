// Admin ▸ Suppliers (Inventory Worker): add / edit suppliers with contact
// details; active ones feed the product form's supplier dropdown.
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')

const src = (file) => readFileSync(path.join(__dirname, '..', 'apps-script-source', file), 'utf8')
const plain = (x) => JSON.parse(JSON.stringify(x))

function setup({ sheets = {}, admin = true } = {}) {
  const store = sheets
  const ctx = vm.createContext({
    Logger: { log() {} },
    JSON,
    SHEETS: { SUPPLIERS: 'Suppliers', PRODUCTS: 'Products' },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    requireAdmin_: () => {
      if (!admin) throw new Error('Permission denied: adminOrders')
      return { username: 'boss', outlet: 'TS3' }
    },
    apiOk: (data, code) => ({ success: true, data, code }),
    apiFail: (error, code) => ({ success: false, data: null, error, code }),
  })
  vm.runInContext(src('repo.gs'), ctx, { filename: 'repo.gs' })
  vm.runInContext(src('inventoryWorker.gs'), ctx, { filename: 'inventoryWorker.gs' })
  const sheetOf = (range) => String(range).split('!')[0]
  ctx.Repo.adapter = {
    getHeaders: (name) => (store[name] ? store[name][0] : []),
    getValues: (range) => (store[sheetOf(range)] || []).map((r) => r.slice()),
    ensureTable: (name, headers) => { if (!store[name] || !store[name].length) store[name] = [headers.slice()] },
    appendRows: (name, rows) => { store[sheetOf(name)].push(...rows.map((r) => r.slice())) },
    clearRange: (range) => { const n = sheetOf(range); store[n] = [store[n][0]] },
    updateValues: (range, rows) => {
      const n = sheetOf(range)
      if (!/!A1:[A-Z]+1$/.test(range)) throw new Error('only header updates expected: ' + range)
      const width = rows[0].length
      store[n] = store[n].map((r, i) => (i === 0 ? rows[0].slice() : [...r, ...Array(Math.max(0, width - r.length)).fill('')]))
    },
  }
  return { ctx, store }
}

const acme = { name: 'Acme Foods', contactPerson: 'Budi', phone: '+62 812-3456', email: 'budi@acme.id', address: 'Jl. Raya 1', notes: '' }

test('a new supplier creates the Suppliers tab and shows in the list and the product dropdown', () => {
  const { ctx, store } = setup()
  const r = plain(ctx.InventoryWorker.saveSupplier({ supplier: acme, isNew: true }, {}))
  assert.equal(r.success, true)
  assert.deepEqual(plain(store.Suppliers[0]), ['Supplier Name', 'Contact Person', 'Phone', 'Email', 'Address', 'Notes', 'Active', 'Updated By', 'Updated At'])
  const list = plain(ctx.InventoryWorker.listSuppliers({}, {})).data.suppliers
  assert.equal(list.length, 1)
  assert.equal(list[0].phone, '+62 812-3456')
  assert.equal(list[0].active, true)
  assert.equal(list[0].updatedBy, 'boss')
  assert.deepEqual(plain(ctx.activeSupplierNames_()), ['Acme Foods'])
})

test('editing updates contact details; inactive suppliers leave the dropdown but stay listed', () => {
  const { ctx, store } = setup()
  ctx.InventoryWorker.saveSupplier({ supplier: acme, isNew: true }, {})
  ctx.InventoryWorker.saveSupplier({ supplier: { name: 'Beta', phone: '0811' }, isNew: true }, {})
  const r = plain(ctx.InventoryWorker.saveSupplier({ supplier: { ...acme, name: 'acme foods', phone: '0899', active: false } }, {}))
  assert.equal(r.success, true)
  assert.equal(store.Suppliers.length, 3) // header + 2, no duplicate
  const list = plain(ctx.InventoryWorker.listSuppliers({}, {})).data.suppliers
  const a = list.find((s) => s.name === 'Acme Foods') // stored spelling kept
  assert.equal(a.phone, '0899')
  assert.equal(a.active, false)
  assert.deepEqual(plain(ctx.activeSupplierNames_()), ['Beta'])
})

test('an existing Suppliers sheet keeps its columns; missing ones are added at the end', () => {
  const { ctx, store } = setup({ sheets: { Suppliers: [['Supplier', 'Phone Number'], ['Old Co', '021']] } })
  assert.deepEqual(plain(ctx.activeSupplierNames_()), ['Old Co'])
  ctx.InventoryWorker.saveSupplier({ supplier: { name: 'New Co', phone: '022', email: 'a@b.co' }, isNew: true }, {})
  assert.deepEqual(plain(store.Suppliers[0].slice(0, 3)), ['Supplier', 'Phone Number', 'Contact Person'])
  const list = plain(ctx.InventoryWorker.listSuppliers({}, {})).data.suppliers
  assert.deepEqual(list.map((s) => [s.name, s.phone]), [['New Co', '022'], ['Old Co', '021']])
})

test('rejects duplicates, bad contact details and non-admins', () => {
  const { ctx } = setup()
  ctx.InventoryWorker.saveSupplier({ supplier: acme, isNew: true }, {})
  assert.match(plain(ctx.InventoryWorker.saveSupplier({ supplier: { name: 'ACME FOODS' }, isNew: true }, {})).error, /already exists/)
  assert.match(plain(ctx.InventoryWorker.saveSupplier({ supplier: { name: '' }, isNew: true }, {})).error, /required/)
  assert.match(plain(ctx.InventoryWorker.saveSupplier({ supplier: { name: 'X', email: 'nope' }, isNew: true }, {})).error, /Email/)
  assert.match(plain(ctx.InventoryWorker.saveSupplier({ supplier: { name: 'X', phone: 'call me' }, isNew: true }, {})).error, /Phone/)
  assert.match(plain(ctx.InventoryWorker.saveSupplier({ supplier: { name: 'Ghost' } }, {})).error, /not found/)
  const other = setup({ admin: false })
  assert.throws(() => other.ctx.InventoryWorker.saveSupplier({ supplier: acme, isNew: true }, {}), /Permission denied/)
  assert.throws(() => other.ctx.InventoryWorker.listSuppliers({}, {}), /Permission denied/)
})
