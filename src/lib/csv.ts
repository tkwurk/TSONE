/**
 * CSV export of report tables as they are shown on screen (after the user's
 * filter and sort). Display only: the numbers come from the rendered table and
 * are never sent back to the server.
 */
import { localDate } from './dates'
import { currencySymbol, getCurrency } from './currency'

export type CsvCell = string | number

/** RFC 4180 quoting; CRLF rows; a BOM is added by downloadCsv for Excel. */
export function toCsv(rows: CsvCell[][]): string {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          let s = typeof cell === 'number' ? String(cell) : cell
          // Stop spreadsheet formula injection from text that starts with = + - @.
          if (typeof cell === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`
          return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
        })
        .join(','),
    )
    .join('\r\n')
}

/**
 * Turn a number the app formatted ("Rp 1.234.567", "IDR 1,234", "1.234,5",
 * "-12") back into a number, so spreadsheets can sum it. Anything else (dates,
 * times, codes with leading zeros, percentages) stays text.
 */
export function parseDisplayNumber(text: string, lang: string): number | null {
  let s = text.replace(/[\s  ]/g, '').replace(/−/g, '-')
  // Drop the main currency's symbol or code ("Rp", "US$", "SGD"), nothing else: "TS4" is not a number.
  const sign = s.startsWith('-') ? '-' : ''
  const symbol = [currencySymbol('id-ID'), currencySymbol('en-US'), getCurrency().code].find((c) => s.startsWith(sign + c))
  if (symbol) s = sign + s.slice(sign.length + symbol.length)
  if (!s) return null
  const group = lang === 'id' ? '.' : ','
  const dec = lang === 'id' ? ',' : '.'
  const g = `\\${group}`
  const d = `\\${dec}`
  const grouped = new RegExp(`^-?\\d{1,3}(${g}\\d{3})+(${d}\\d+)?$`)
  const plain = new RegExp(`^-?(0|[1-9]\\d*)(${d}\\d+)?$`)
  if (!grouped.test(s) && !plain.test(s)) return null
  s = s.split(group).join('').replace(dec, '.')
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

function cellText(cell: HTMLTableCellElement): string {
  const raw = cell.getAttribute('data-csv')
  return (raw ?? cell.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** Expand colSpan so each row lines up with the header. */
function expand(row: HTMLTableRowElement): string[] {
  const out: string[] = []
  for (const cell of Array.from(row.cells)) {
    out.push(cellText(cell))
    for (let i = 1; i < cell.colSpan && i < 100; i++) out.push('')
  }
  return out
}

/**
 * Read every <table> inside `root`: the header of the first table, then the
 * body rows of all of them (grouped reports draw one table per group).
 * Columns with an empty header (edit/delete buttons) are left out.
 */
export function tablesToRows(root: ParentNode, lang: string): CsvCell[][] {
  const tables = Array.from(root.querySelectorAll('table'))
  if (!tables.length) return []
  const headRow = tables[0].tHead?.rows[0]
  const header = headRow ? expand(headRow).map((h) => h.replace(/\s*[▲▼]$/, '')) : []
  const keep = header.map((h, i) => (h ? i : -1)).filter((i) => i >= 0)
  const pick = (cells: string[]) => (keep.length ? keep.map((i) => cells[i] ?? '') : cells)

  const out: CsvCell[][] = []
  if (header.length) out.push(pick(header))
  for (const table of tables) {
    for (const body of Array.from(table.tBodies)) {
      for (const row of Array.from(body.rows)) {
        if (row.hasAttribute('data-csv-skip')) continue
        const cells = pick(expand(row))
        if (cells.every((c) => !c)) continue
        out.push(cells.map((c) => parseDisplayNumber(c, lang) ?? c))
      }
    }
  }
  return out
}

/** "Sales lines" → "sales-lines_TS3_2026-12-24.csv" (business date, not UTC). */
export function csvFileName(name: string, outlet?: string): string {
  const slug = (s: string) => s.trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase()
  return [slug(name) || 'report', outlet ? outlet.replace(/[^\w-]+/g, '') : '', localDate()].filter(Boolean).join('_') + '.csv'
}

export function downloadCsv(fileName: string, rows: CsvCell[][]): void {
  const blob = new Blob(['﻿' + toCsv(rows)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
