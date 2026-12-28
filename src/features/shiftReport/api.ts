import { api } from '@/services/api'
import type { AuthContext } from '@/services/api'

export interface ShiftKitchenItem {
  productCode: string
  name: string
  leftoverFromYesterday: number
  cookedToday: number
  soldToday: number
  /** System count (server). */
  remaining: number
}

export interface ShiftStaff {
  id: string
  name: string
}

/** Cash of one other currency in a saved report. */
export interface ShiftOtherCash {
  currency: string
  expectedCash: number
  countedCash: number
  cashVariance: number
}

/** What expected cash is made of: today's cash only (server-computed). */
export interface ShiftCashBreakdown {
  cashSales: number
  cashExpenses: number
  cashPurchases: number
  cashDeposits: number
  cashExchanged?: number
  stale?: boolean
}

/** Expected cash of one other currency. `active` = it moved today, so it must be counted. */
export interface ShiftExpectedOther extends ShiftCashBreakdown {
  currency: string
  expected: number
  active: boolean
}

export interface ShiftReportRow {
  reportId: string
  submittedAt: string
  submittedBy: string
  handedTo: string
  expectedCash: number
  countedCash: number
  cashVariance: number
  otherCash?: ShiftOtherCash[]
  kitchenMismatches: number
}

export interface ShiftReportBundle {
  outlet: string
  businessDate: string
  asOf: string
  expectedCash: number
  expectedCashBreakdown?: ShiftCashBreakdown
  /** Other currencies to count, each on its own. */
  otherCash?: ShiftExpectedOther[]
  kitchen: ShiftKitchenItem[]
  staff: ShiftStaff[]
  todayReports: ShiftReportRow[]
}

export interface ShiftKitchenMismatch {
  productCode: string
  name: string
  system: number
  actual: number
  diff: number
}

/** Saved report as returned by the server (all figures server-computed). */
export interface ShiftReportSummary {
  reportId: string
  submittedAt: string
  businessDate: string
  outlet: string
  submittedBy: string
  handedTo: string
  expectedCash: number
  countedCash: number
  cashVariance: number
  otherCash?: ShiftOtherCash[]
  kitchenItems: number
  kitchenMismatches: ShiftKitchenMismatch[]
  /** Every kitchen line (system vs. actual), when the server sends it. */
  kitchenDetails?: ShiftKitchenMismatch[]
  notes: string
}

type CashFigures = Pick<ShiftReportSummary, 'expectedCash' | 'countedCash' | 'cashVariance' | 'otherCash'>

/** A report's cash per currency, the main one (code '') first. Never added together. */
export const cashOf = (r: CashFigures): ShiftOtherCash[] => [
  { currency: '', expectedCash: r.expectedCash, countedCash: r.countedCash, cashVariance: r.cashVariance },
  ...(r.otherCash ?? []),
]

export const hasCashDifference = (r: CashFigures) => cashOf(r).some((c) => c.cashVariance !== 0)

export interface ShiftReportSubmission {
  countedCash: number
  otherCash?: { currency: string; countedCash: number }[]
  cashConfirmed: boolean
  receiverId: string
  /** Each item is either confirmed as correct, or given the real count. */
  kitchen: { productCode: string; confirmed?: boolean; actual?: number }[]
  notes: string
}

export const getShiftReport = (auth: AuthContext) => api.shiftReport<ShiftReportBundle>(auth)

export const newShiftRequestId = () => `shift-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`

/** Reuse the same `requestId` when retrying one submission, so it is saved once. */
export const submitShiftReport = (p: ShiftReportSubmission, requestId: string, auth: AuthContext) =>
  api.submitShiftReport<ShiftReportSummary>({ ...p, clientRequestId: requestId }, auth)

/** A saved report from history: the summary plus every kitchen line (matching or not). */
export interface ShiftReportDetail extends ShiftReportSummary {
  kitchenDetails: ShiftKitchenMismatch[]
}

export const getShiftHistory = (startDate: string, endDate: string, auth: AuthContext) =>
  api.shiftHistory<{ outlet: string; startDate: string; endDate: string; rows: ShiftReportDetail[] }>(startDate, endDate, auth)
