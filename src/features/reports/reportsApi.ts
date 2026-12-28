import { callApi, callPositional, callSecure, rpc } from '@/services/api'
import type { ApiEnvelope, AuthContext } from '@/services/api'

const parseMaybeJson = <T,>(d: unknown): T | null => {
  if (d == null) return null
  if (typeof d === 'string') {
    try {
      return JSON.parse(d) as T
    } catch {
      return null
    }
  }
  return d as T
}

// ── P&L ──
export interface PnlRow {
  label?: string
  date?: string
  sales: number
  purchases: number
  expenses: number
  profit: number
  isFuture?: boolean
  isPartial?: boolean
}
export interface PnlCategory {
  category: string
  sales: number
  purchases: number
  expenses: number
  salesPct?: number
  profit: number
}
export interface PnlBundle {
  year: number
  daily: PnlRow[]
  monthly: PnlRow[]
  category: { categories: PnlCategory[]; totalExpenses: number }
  monthlyCategory?: Record<string, unknown>
  /** Set on the entries of `currencies` only; blank = the main currency. */
  currency?: string
  /** The year in each other currency that was used. Never added to the amounts above. */
  currencies?: PnlBundle[]
}

export async function fetchPnl(year: number, auth: AuthContext): Promise<{ data: PnlBundle | null; error: string | null }> {
  const r = await callSecure<PnlBundle>('getPnLBundleSecure', { year }, auth)
  if (!r.ok) return { data: null, error: r.error }
  // apiOk copies the bundle's keys onto the envelope; accept either shape.
  const d = (r.data as unknown as { data?: PnlBundle }) ?? {}
  return { data: (d.data as PnlBundle) ?? (r.data as PnlBundle), error: null }
}

// ── Usage ──
export interface UsageRow {
  month: string
  category: string
  name: string
  qty: number
}
export async function fetchUsage(auth: AuthContext): Promise<UsageRow[]> {
  const r = await callPositional<unknown>('getMonthlyUsageReport', [auth.deviceId, auth.username])
  return Array.isArray(r.data) ? (r.data as UsageRow[]) : []
}

// ── Sales by date ──
/** One product row inside the nested summary (summary[category][itemKey]). */
export interface SalesSummaryItem {
  qty?: number
  sales?: number
  itemName?: string
  productCode?: string
  price?: number
  isLeftover?: boolean
  [k: string]: unknown
}
export interface SalesSummary {
  date: string
  /** Nested by category → itemKey → record (see getSalesSummaryByDate). */
  summary: Record<string, Record<string, SalesSummaryItem>>
  totalSales: number
  totalSalesByCash: number
  totalSalesByNonCash: number
  salesByPaymentMethod: Record<string, number>
  totalDiscounts: number
  discountsByPaymentMethod: Record<string, number>
  netSalesByPaymentMethod: Record<string, { gross: number; discount: number; net: number }>
  /** Drawer cash for the day, calculated as on the Shift Report; null when unavailable. */
  cash?: {
    expected: number
    cashSales: number
    cashExpenses: number
    cashPurchases: number
    cashDeposits: number
    cashExchanged?: number
    stale?: boolean
  } | null
  ordersCount: number
  itemsCount?: number
  totalDeposits: number
  totalDepositsByQris?: number
  missedOrdersCount: number
  missedOrdersTotal: number
  /** Set on the entries of `currencies` only; blank = the main currency. */
  currency?: string
  /** The day in each other currency that had activity. Never added to the amounts above. */
  currencies?: SalesSummary[]
}
export interface OrderLine {
  /** Orders sheet row (from the server), used to identify the line when changing payment. */
  rowIndex?: number
  orderNumber?: string
  /** Backend sends `timestamp` (ISO); `time` kept for legacy callers. */
  timestamp?: string
  time?: string
  /** Backend sends `productName`; `product`/`name` kept as fallbacks. */
  productName?: string
  product?: string
  name?: string
  qty?: number
  price?: number
  /** Backend sends `lineTotal`; `total` kept as a fallback. */
  lineTotal?: number
  total?: number
  /** Blank = the main currency. */
  currency?: string
  category?: string
  payment?: string
  username?: string
  [k: string]: unknown
}

export interface OrderPaymentChange {
  orderNumber: string
  method: string
  currency?: string
  lines: number
  total: number
  deposited: number
  discountMoved: boolean
}

/** Switch a today's Cash order (all its lines) to another payment method; the server validates and writes. */
export async function changeOrderPayment(
  auth: AuthContext,
  line: Pick<OrderLine, 'rowIndex' | 'orderNumber'>,
  method: string,
): Promise<OrderPaymentChange> {
  const res = await callApi<{ steps: { orderPayment: ApiEnvelope<OrderPaymentChange> } }>(
    'order.payment.changed',
    { rowIndex: line.rowIndex, orderNumber: line.orderNumber, method },
    auth,
  )
  const step = res.data?.steps?.orderPayment
  if (!res.success || !step?.success || !step.data) throw new Error(step?.error || res.error || 'Unable to change the payment method.')
  return step.data
}

export async function fetchSalesSummary(date: string, auth: AuthContext): Promise<SalesSummary | null> {
  const r = await rpc<unknown>('getSalesSummaryByDate', [{ dateString: date, _authContext: auth }])
  return r.success ? parseMaybeJson<SalesSummary>(r.data) : null
}

export async function fetchOrderLines(date: string, auth: AuthContext): Promise<OrderLine[]> {
  const r = await rpc<unknown>('getOrderLinesByDate', [{ dateString: date, _authContext: auth }])
  const d = r.success ? parseMaybeJson<{ lines?: OrderLine[] }>(r.data) : null
  return d?.lines ?? []
}

// ── Sales summary key figures (screen + WhatsApp share use the same list) ──
export interface SalesFigure {
  label: string
  value: string
  tone?: 'ok' | 'bad'
  /** Heading the figure is listed under in the WhatsApp message. */
  section: 'sales' | 'payments' | 'details' | 'other'
}

const cashFirst = ([a]: [string, unknown], [b]: [string, unknown]) =>
  a === 'Cash' ? -1 : b === 'Cash' ? 1 : a.localeCompare(b)

/**
 * Every key figure shown on Sales Summary, in screen order. Display only: the
 * amounts come from the server's summary (getSalesSummaryByDate).
 */
export function salesKeyFigures(
  summary: SalesSummary,
  t: (key: string) => string,
  fmtMoney: (amount: number) => string,
  fmtNum: (n: number) => string,
): SalesFigure[] {
  const methods = Object.entries(summary.netSalesByPaymentMethod || {}).sort(cashFirst)
  const out: SalesFigure[] = [{ label: t('dep.totalSales'), value: fmtMoney(summary.totalSales), tone: 'ok', section: 'sales' }]
  if (summary.totalDiscounts > 0) {
    out.push({ label: 'Net Sales', value: fmtMoney(summary.totalSales - summary.totalDiscounts), tone: 'ok', section: 'sales' })
  }
  for (const [method, d] of methods) out.push({ label: `${method} (Net)`, value: fmtMoney(d.net), tone: 'ok', section: 'payments' })
  out.push({
    label: 'Cash In Hand',
    value: summary.cash ? fmtMoney(summary.cash.expected) : '—',
    tone: summary.cash ? (summary.cash.expected < 0 ? 'bad' : 'ok') : undefined,
    section: 'payments',
  })
  for (const [method, d] of methods) {
    out.push({ label: `${method} (Gross)`, value: fmtMoney(d.gross), section: 'details' })
    if (d.discount > 0) out.push({ label: `${method} (Discount)`, value: `−${fmtMoney(d.discount)}`, tone: 'bad', section: 'details' })
  }
  out.push({ label: 'Cash Purchases', value: summary.cash ? fmtMoney(summary.cash.cashPurchases) : '—', section: 'other' })
  out.push({ label: t('sales.orders'), value: fmtNum(summary.ordersCount), section: 'other' })
  out.push({ label: t('dep.totalDeposits'), value: fmtMoney(summary.totalDeposits), section: 'other' })
  out.push({
    label: t('sales.missed'),
    value: `${fmtNum(summary.missedOrdersCount ?? 0)} · ${fmtMoney(summary.missedOrdersTotal ?? 0)}`,
    tone: summary.missedOrdersCount ? 'bad' : undefined,
    section: 'other',
  })
  return out
}

/** Key figures of one currency; the day has one group per currency. */
export interface SalesFigureGroup {
  code: string
  figures: SalesFigure[]
}

/** WhatsApp text with every key figure from the screen, grouped under headings (and per currency when there are several). */
export function formatSalesReportForWhatsApp(date: string, groups: SalesFigureGroup[], outlet?: string): string {
  const headings: Record<SalesFigure['section'], string> = {
    sales: '',
    payments: '*By payment method (net)*',
    details: '*Gross & discount*',
    other: '*Other*',
  }
  const lines = [`📊 *Sales Report${outlet ? ` – ${outlet}` : ''} – ${date}*`]
  for (const { code, figures } of groups) {
    if (groups.length > 1) lines.push('', `💱 *${code}*`)
    for (const section of ['sales', 'payments', 'details', 'other'] as const) {
      const list = figures.filter((f) => f.section === section)
      if (!list.length) continue
      if (section !== 'sales' || groups.length === 1) lines.push('')
      if (headings[section]) lines.push(headings[section])
      for (const f of list) lines.push(`${f.label}: ${f.value}`)
    }
  }
  return lines.join('\n')
}

export { openWhatsAppWithMessage } from '@/lib/whatsapp'
