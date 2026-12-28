/**
 * Business-timezone date helpers.
 *
 * The outlet (and its Apps Script project) run in the outlet's own time zone, set
 * when the outlet was created and loaded after sign-in. A device in a
 * different zone must still see and submit the outlet's "today" and wall-clock
 * time, otherwise reports split across days and submitted times drift.
 * Never use Date#toISOString().slice(0,10) or device-local getters for business dates.
 */
export const DEFAULT_TZ: string = (import.meta.env.VITE_BUSINESS_TZ as string | undefined) || 'Asia/Jakarta'

let businessTz = DEFAULT_TZ
export const businessTimeZone = (): string => businessTz

/** Switch every helper below to the signed-in outlet's zone. */
export function setBusinessTimeZone(zone: string): void {
  if (zone === businessTz) return
  fmt = buildFormats(zone) // Throws on an unknown zone, before anything changes.
  businessTz = zone
}

const pad = (n: number) => String(n).padStart(2, '0')

interface Parts {
  y: number
  m: number
  d: number
  hh: number
  mm: number
}
const buildFormats = (timeZone: string) => ({
  parts: new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }),
  dateTime: new Intl.DateTimeFormat(undefined, {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }),
  date: new Intl.DateTimeFormat(undefined, { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }),
  time: new Intl.DateTimeFormat(undefined, { timeZone, hour: '2-digit', minute: '2-digit' }),
})
let fmt = buildFormats(businessTz)

function tzParts(d: Date): Parts {
  const p: Record<string, number> = {}
  for (const x of fmt.parts.formatToParts(d)) if (x.type !== 'literal') p[x.type] = Number(x.value)
  return { y: p.year, m: p.month, d: p.day, hh: p.hour === 24 ? 0 : p.hour, mm: p.minute }
}

/** YYYY-MM-DD for the given instant, in the business timezone. */
export function localDate(d: Date = new Date()): string {
  const p = tzParts(d)
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`
}

/** YYYY-MM-DDTHH:mm business wall-clock time, for datetime-local inputs sent to the server. */
export function localDateTime(d: Date = new Date()): string {
  const p = tzParts(d)
  return `${localDate(d)}T${pad(p.hh)}:${pad(p.mm)}`
}

/** Shift a YYYY-MM-DD string by N days (pure calendar arithmetic, timezone-agnostic). */
export function addDays(date: string, days: number): string {
  const [y, m, dd] = date.split('-').map(Number)
  const u = new Date(Date.UTC(y, (m || 1) - 1, (dd || 1) + days))
  return `${u.getUTCFullYear()}-${pad(u.getUTCMonth() + 1)}-${pad(u.getUTCDate())}`
}

const asDate = (v: unknown): Date | null => {
  if (v == null || v === '') return null
  const d = v instanceof Date ? v : new Date(String(v))
  return isNaN(d.getTime()) ? null : d
}
/** Display helpers — always render instants in the business timezone. */
export const fmtDateTime = (v: unknown): string => {
  const d = asDate(v)
  return d ? fmt.dateTime.format(d) : v == null ? '' : String(v)
}
export const fmtDateOnly = (v: unknown): string => {
  const d = asDate(v)
  return d ? fmt.date.format(d) : v == null ? '' : String(v)
}
export const fmtTimeOnly = (v: unknown): string => {
  const d = asDate(v)
  return d ? fmt.time.format(d) : v == null ? '' : String(v)
}
