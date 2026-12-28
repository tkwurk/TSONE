import { api, callPositional, callSecure } from '@/services/api'
import type { AuthContext } from '@/services/api'

export interface CashSummary {
  totalSales: number
  totalSalesByCash: number
  totalSalesByNonCash: number
  salesByPaymentMethod?: Record<string, number>
  totalDeposits: number
  depositsByPaymentMethod?: Record<string, number>
  totalCashExpenses: number
  totalDeductibleExpenses: number
  totalCashPurchases: number
  /** Received minus given when notes were exchanged for another currency. */
  cashExchanged?: number
  cashInHand: number
  currentMonthCashInHand?: number
  lastUpdated?: string
  /** Set on the entries of `currencies` only; blank = the main currency. */
  currency?: string
  /** The position in each other currency in use. Never added to the amounts above. */
  currencies?: CashSummary[]
}

export interface DepositRow {
  date: string
  amount: number | string
  account: string
  note: string
  user: string
  outlet: string
  paymentMethod: string
  /** Blank = the main currency. */
  currency?: string
}

export interface Account {
  name: string
  type?: string
  [k: string]: unknown
}

const toAccounts = (d: unknown): Account[] =>
  Array.isArray(d) ? d.map((a) => (typeof a === 'string' ? { name: a } : (a as Account))) : []

export async function fetchDepositAccounts(auth: AuthContext): Promise<Account[]> {
  const r = await callPositional<unknown>('getDepositAccounts', [auth.deviceId, auth.username])
  return toAccounts(r.data)
}

export async function fetchCashSummary(auth: AuthContext): Promise<CashSummary | null> {
  const r = await callPositional<unknown>('getCashSummary', [auth.deviceId, auth.username])
  if (!r.ok) return null
  const d = r.data
  try {
    return (typeof d === 'string' ? JSON.parse(d) : d) as CashSummary
  } catch {
    return null
  }
}

export async function fetchDepositHistory(auth: AuthContext): Promise<DepositRow[]> {
  const r = await callPositional<unknown>('getDepositHistory', [auth.deviceId, auth.username])
  return Array.isArray(r.data) ? (r.data as DepositRow[]) : []
}

export const recordDeposit = (
  p: { amount: number; account: string; note: string; paymentMethod: string; currency?: string },
  auth: AuthContext,
) => callSecure<{ message?: string }>('recordDepositSecure', p, auth)

// ---------- Cash exchanged for another currency ----------
/** Notes given and received; blank currency = the main one. */
export interface CashExchange {
  paidCurrency: string
  paidAmount: number
  receivedCurrency: string
  receivedAmount: number
}

export interface CashExchangeRow extends CashExchange {
  at: string
  note: string
  user: string
}

export const newExchangeRequestId = () => `exchange-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`

/** Reuse the same `requestId` when retrying one exchange, so it is saved once. */
export const exchangeCash = (p: CashExchange & { note: string }, requestId: string, auth: AuthContext) =>
  api.exchangeCash<CashExchange>({ ...p, clientRequestId: requestId }, auth)

export const fetchCashExchanges = (auth: AuthContext) => api.cashExchanges<{ rows: CashExchangeRow[] }>(auth)

// ---------- Daily cash report (all totals computed by the server) ----------
interface CashDailyAmounts {
  totalSales: number
  cashSales: number
  cashExpenses: number
  deductibleExpenses: number
  cashPurchases: number
  deposits: number
  depositsQris: number
  depositsTransfer: number
  salesByPaymentMethod: Record<string, number>
  depositsByPaymentMethod: Record<string, number>
  /** Received minus given when notes were exchanged for another currency. */
  cashExchanged?: number
  cashInHand: number
}

export interface CashDailyDay extends CashDailyAmounts {
  date: string
  month: string
  dailyNet: number
}

export interface CashDailyMonth extends CashDailyAmounts {
  month: string
  days: number
  net: number
}

export interface CashDailyReport {
  outlet: string
  today: string
  days: CashDailyDay[]
  months: CashDailyMonth[]
  total: CashDailyAmounts & { net: number }
  salesMethods: string[]
  depositMethods: string[]
  /** The incremental sync was skipped (another one was running): numbers may lag a little. */
  stale?: boolean
  /** Set on the entries of `currencies` only; blank = the main currency. */
  currency?: string
  /** The same report for each other currency in use. Never added to the amounts above. */
  currencies?: Omit<CashDailyReport, 'outlet' | 'today' | 'stale'>[]
}

export const fetchCashDailyReport = (auth: AuthContext) => api.cashDaily<CashDailyReport>(auth)
