// Unit tests for src/lib/csv.ts (CSV export of report tables).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

function load() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'csv.ts'), 'utf8')
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const mod = { exports: {} }
  const req = (id) => {
    if (id === './dates') return { localDate: () => '2026-12-24' }
    if (id === './currency') return { currencySymbol: () => 'Rp', getCurrency: () => ({ code: 'IDR', decimals: 0 }) }
    throw new Error('unexpected require ' + id)
  }
  new Function('exports', 'require', 'module', js)(mod.exports, req, mod)
  return mod.exports
}
const csv = load()

// Minimal stand-ins for the DOM table API that tablesToRows reads.
const cell = (text, opts = {}) => ({
  textContent: text,
  colSpan: opts.colSpan || 1,
  getAttribute: (k) => (k === 'data-csv' && 'csv' in opts ? opts.csv : null),
})
const row = (cells, skip = false) => ({ cells, hasAttribute: (k) => skip && k === 'data-csv-skip' })
const table = (head, bodyRows) => ({ tHead: head ? { rows: [row(head.map((h) => cell(h)))] } : null, tBodies: [{ rows: bodyRows }] })
const root = (...tables) => ({ querySelectorAll: () => tables })

test('parseDisplayNumber reads money and numbers in both languages', () => {
  assert.equal(csv.parseDisplayNumber('Rp 1.234.567', 'id'), 1234567)
  assert.equal(csv.parseDisplayNumber('-Rp 5.000', 'id'), -5000)
  assert.equal(csv.parseDisplayNumber('1.234,5', 'id'), 1234.5)
  assert.equal(csv.parseDisplayNumber('IDR 1,234', 'en'), 1234)
  assert.equal(csv.parseDisplayNumber('-IDR 1,234,000', 'en'), -1234000)
  assert.equal(csv.parseDisplayNumber('12.5', 'en'), 12.5)
  assert.equal(csv.parseDisplayNumber('0', 'id'), 0)
})

test('parseDisplayNumber leaves dates, times, codes and text alone', () => {
  for (const s of ['24/12/2026', '2026-12-24', '10:30', '007', '25%', 'Cash', '', '1.23', 'TS3-0001']) {
    assert.equal(csv.parseDisplayNumber(s, 'id'), null, s)
  }
  assert.equal(csv.parseDisplayNumber('1.234', 'en'), 1.234) // en decimal point
})

test('toCsv quotes, escapes and blocks formula injection', () => {
  const out = csv.toCsv([
    ['Name', 'Total'],
    ['Nasi "Goreng", pedas', 12000],
    ['=SUM(A1)', -5],
    ['line\nbreak', 0],
  ])
  assert.equal(out, 'Name,Total\r\n"Nasi ""Goreng"", pedas",12000\r\n\'=SUM(A1),-5\r\n"line\nbreak",0')
})

test('tablesToRows: header once, rows of every table, drops button columns and skipped rows', () => {
  const t1 = table(['Product', 'Qty ▲', ''], [
    row([cell('Kopi'), cell('1.200'), cell('✏️')]),
    row([cell('No data', { colSpan: 3 })], true),
  ])
  const t2 = table(['Product', 'Qty', ''], [row([cell('  Teh \n manis '), cell('3'), cell('✏️')])])
  assert.deepEqual(csv.tablesToRows(root(t1, t2), 'id'), [
    ['Product', 'Qty'],
    ['Kopi', 1200],
    ['Teh manis', 3],
  ])
})

test('tablesToRows: colSpan group rows line up and data-csv overrides the text', () => {
  const t = table(['Product', 'Qty', 'Total'], [
    row([cell('Drinks — Rp 30.000 · 3', { colSpan: 3, csv: 'Drinks' })]),
    row([cell('Kopi'), cell('3'), cell('Rp 30.000')]),
  ])
  assert.deepEqual(csv.tablesToRows(root(t), 'id'), [
    ['Product', 'Qty', 'Total'],
    ['Drinks', '', ''],
    ['Kopi', 3, 30000],
  ])
})

test('csvFileName uses name, outlet and business date', () => {
  assert.equal(csv.csvFileName('Profit Loss Monthly', 'TS3'), 'profit-loss-monthly_TS3_2026-12-24.csv')
  assert.equal(csv.csvFileName('stock'), 'stock_2026-12-24.csv')
})
