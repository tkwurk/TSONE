// New-outlet wizard (Setup Worker): validates the answers and builds the new
// spreadsheet's tabs — live header rows for empty tabs, templates otherwise,
// plus the admin login, payment methods and accounts as starter rows.
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')

const src = (file) => readFileSync(path.join(__dirname, '..', 'apps-script-source', file), 'utf8')
const plain = (x) => JSON.parse(JSON.stringify(x))

function setup({ liveHeaders = {}, admin = true } = {}) {
  const created = []
  const cache = {}
  const audit = []
  const ctx = vm.createContext({
    Logger: { log() {} },
    JSON,
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => '', setProperty() {} }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => null },
    CacheService: { getScriptCache: () => ({ get: (k) => cache[k] ?? null, put: (k, v) => { cache[k] = v } }) },
    requireAdmin_: () => {
      if (!admin) throw new Error('Permission denied: adminOrders')
      return { username: 'boss', outlet: 'TS3' }
    },
    writeAuditLog_: (...a) => audit.push(a),
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    apiOk: (data, code) => ({ success: true, data, code }),
    apiFail: (error, code) => ({ success: false, data: null, error, code }),
  })
  vm.runInContext(src('config.js'), ctx, { filename: 'config.js' })
  vm.runInContext(src('roles.js'), ctx, { filename: 'roles.js' })
  vm.runInContext(src('people.js'), ctx, { filename: 'people.js' })
  vm.runInContext(src('utils.js'), ctx, { filename: 'utils.js' })
  vm.runInContext(src('repo.gs'), ctx, { filename: 'repo.gs' })
  vm.runInContext(src('currency.gs'), ctx, { filename: 'currency.gs' })
  vm.runInContext(src('outletClock.gs'), ctx, { filename: 'outletClock.gs' })
  vm.runInContext(src('setupWorker.gs'), ctx, { filename: 'setupWorker.gs' })
  const store = {}
  ctx.Repo.adapter = {
    getHeaders: (name) => (store[name] ? store[name][0] : liveHeaders[name] || []),
    getValues: (range) => { const n = String(range).split('!')[0]; return (store[n] || []).map((r) => r.slice()) },
    ensureTable: (name, headers) => { if (!store[name]) store[name] = [headers.slice()] },
    appendRows: (name, rows) => { store[name].push(...rows.map((r) => r.slice())) },
    clearRange: (range) => { const n = String(range).split('!')[0]; store[n] = [store[n][0]] },
    createStore: (title, tables) => {
      created.push({ title, tables: plain(tables) })
      return { id: 'NEW_ID', url: 'https://sheet/NEW_ID', tables: tables.map((t) => t.name) }
    },
  }
  return { ctx, created, audit, store }
}

const answers = (over = {}) => ({
  clientRequestId: 'setup-1',
  outlet: 'aa1',
  currency: 'PKR',
  timeZone: 'Asia/Karachi',
  admin: { personId: 'owner', displayName: 'Owner', pin: '1234', email: '' },
  paymentMethods: [
    { name: 'Cash', modules: ['selling', 'purchasing'], openDrawer: true, autoDeposit: false },
    { name: 'QRIS', modules: ['selling'], autoDeposit: true },
    { name: 'Cash Deposit', modules: ['deposit'] },
  ],
  accounts: [
    { name: 'BCA', type: 'Deposit' },
    { name: 'Gas', type: 'Expense' },
  ],
  ...over,
})

test('creates every required tab with starter rows', () => {
  const { ctx, created, audit } = setup()
  const r = plain(ctx.SetupWorker.createOutletSpreadsheet(answers(), {}))
  assert.equal(r.success, true)
  assert.equal(r.data.outlet, 'AA1')
  assert.equal(r.data.spreadsheetUrl, 'https://sheet/NEW_ID')
  assert.equal(created.length, 1)
  assert.equal(created[0].title, 'TS AA1')
  const tabs = Object.fromEntries(created[0].tables.map((t) => [t.name, t]))
  assert.deepEqual(Object.keys(tabs), ['Products', 'Orders', 'People', 'Deposits', 'Expenses', 'Accounts', 'PaymentMethod', 'Purchases', 'OutletSettings'])
  // People: one admin who can log in at AA1
  assert.deepEqual(tabs.People.rows, [['owner', 'Owner', '1234', 'AA1', 'admin', '', '', '', '', 'Y', 'Y', '', '']])
  // Payment methods: modules, drawer and auto-deposit flags
  assert.deepEqual(tabs.PaymentMethod.rows[0], ['PM1', 'Cash', '', 'Active', 'AA1', 'selling,purchasing', 'Y', 'N'])
  assert.deepEqual(tabs.PaymentMethod.rows[2], ['PM3', 'Cash Deposit', '', 'Active', 'AA1', 'deposit', 'N', 'N'])
  assert.deepEqual(tabs.Accounts.rows, [['BCA', 'Deposit'], ['Gas', 'Expense']])
  assert.equal(tabs.Orders.rows.length, 0)
  assert.equal(audit.length, 1)
})

test('empty tabs copy this outlet\'s header row; templates fill the gaps', () => {
  const live = ['PRODUCTCODE', 'NAME', 'PRICE', 'MY_EXTRA', 'ACTIVE']
  const { ctx, created } = setup({ liveHeaders: { Products: live } })
  ctx.SetupWorker.createOutletSpreadsheet(answers({ attendance: true }), {})
  const tabs = Object.fromEntries(created[0].tables.map((t) => [t.name, t]))
  assert.deepEqual(tabs.Products.headers, live)
  assert.deepEqual(tabs.Deposits.headers, ['Date', 'Amount', 'Account', 'Note', 'Username', 'Outlet', 'PaymentMethod'])
  assert.ok(tabs.attendance, 'attendance tab when Attendance is turned on')
})

test('a retried request creates the spreadsheet only once', () => {
  const { ctx, created } = setup()
  ctx.SetupWorker.createOutletSpreadsheet(answers(), {})
  const again = plain(ctx.SetupWorker.createOutletSpreadsheet(answers(), {}))
  assert.equal(again.success, true)
  assert.equal(created.length, 1)
})

test('rejects bad answers without creating anything', () => {
  const cases = [
    [{ outlet: 'A' }, /Outlet code/],
    [{ admin: { personId: 'owner', pin: '12' } }, /PIN/],
    [{ paymentMethods: [{ name: 'Cash Deposit', modules: ['deposit'] }] }, /for selling/],
    [{ paymentMethods: [{ name: 'Cash', modules: ['selling'] }, { name: 'cash', modules: ['selling'] }] }, /twice/],
    [{ accounts: [{ name: 'Gas', type: 'Expense' }] }, /deposit account/],
    [{ accounts: [{ name: 'X', type: 'Asset' }] }, /Unknown account type/],
  ]
  for (const [over, re] of cases) {
    const { ctx, created } = setup()
    const r = plain(ctx.SetupWorker.createOutletSpreadsheet(answers({ ...over, clientRequestId: 'x' + Math.random().toString(36).slice(2) }), {}))
    assert.equal(r.success, false, JSON.stringify(over))
    assert.match(r.error, re)
    assert.equal(created.length, 0)
  }
})

test('only admins can create an outlet spreadsheet', () => {
  const { ctx, created } = setup({ admin: false })
  assert.throws(() => ctx.SetupWorker.createOutletSpreadsheet(answers(), {}), /Permission denied/)
  assert.equal(created.length, 0)
})

const SCRIPT_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefghijklm'
const DEPLOY_ID = 'AKfycbxAbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefghij'

test('registry: an admin registers a deployed outlet; the public list shows it', () => {
  const { ctx, store } = setup()
  assert.deepEqual(plain(ctx.SetupWorker.listOutlets({}, {})).data.outlets, [])
  const r = plain(ctx.SetupWorker.registerOutlet({ name: 'aa1', scriptId: SCRIPT_ID, deploymentId: DEPLOY_ID }, {}))
  assert.equal(r.success, true)
  assert.equal(r.data.url, `https://script.google.com/macros/s/${DEPLOY_ID}/exec`)
  assert.equal(store.OutletRegistry.length, 2)
  assert.deepEqual(plain(ctx.SetupWorker.listOutlets({}, {})).data.outlets, [
    { name: 'AA1', url: `https://script.google.com/macros/s/${DEPLOY_ID}/exec`, scriptId: SCRIPT_ID, deploymentId: DEPLOY_ID },
  ])
})

test('registry: registering the same outlet again updates it; inactive outlets are hidden', () => {
  const { ctx, store } = setup()
  ctx.SetupWorker.registerOutlet({ name: 'AA1', scriptId: SCRIPT_ID, deploymentId: DEPLOY_ID }, {})
  ctx.SetupWorker.registerOutlet({ name: 'BB2', scriptId: SCRIPT_ID, deploymentId: DEPLOY_ID }, {})
  const r = plain(ctx.SetupWorker.registerOutlet({ name: 'AA1', scriptId: SCRIPT_ID, deploymentId: DEPLOY_ID, active: false }, {}))
  assert.equal(r.data.updated, true)
  assert.equal(store.OutletRegistry.length, 3) // header + 2 outlets, no duplicate
  assert.deepEqual(plain(ctx.SetupWorker.listOutlets({}, {})).data.outlets.map((o) => o.name), ['BB2'])
})

test('registry: rejects bad IDs and non-admins', () => {
  const { ctx } = setup()
  assert.match(plain(ctx.SetupWorker.registerOutlet({ name: 'AA1', scriptId: 'short', deploymentId: DEPLOY_ID }, {})).error, /script ID/)
  assert.match(plain(ctx.SetupWorker.registerOutlet({ name: 'AA1', scriptId: SCRIPT_ID, deploymentId: 'xyz' }, {})).error, /deployment ID/)
  const other = setup({ admin: false })
  assert.throws(() => other.ctx.SetupWorker.registerOutlet({ name: 'AA1', scriptId: SCRIPT_ID, deploymentId: DEPLOY_ID }, {}), /Permission denied/)
})
