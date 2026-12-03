import { api, callSecure } from '@/services/api'
import type { AuthContext } from '@/services/api'

export interface CookingProduct {
  productCode: string
  name: string
  category?: string
  sellUnit?: string
  recookThreshold?: number
  cookedToday?: number
}

export interface CookRequest {
  requestId: string
  createdAt?: string
  outlet?: string
  productCode?: string
  productName?: string
  requestedQty: number
  requestedBy?: string
  status: 'REQUESTED' | 'COOKING' | 'DONE' | 'CANCELLED' | string
  severity?: string
  remaining?: number | null
  updatedAt?: string
  handledBy?: string
  notes?: string
  source?: string
  lastNotifiedAt?: string
  notifyCount?: number
}

export interface CookingHistoryRow {
  cookingId: string
  startTime: string
  endTime: string
  productCode: string
  productName: string
  qty: number
  chef: string
  outlet: string
  status: string
  notes: string
}

export interface TodayReportItem {
  productCode?: string
  name: string
  category?: string
  leftoverFromYesterday?: number
  cookedToday?: number
  soldToday?: number
  remaining: number
  recookThreshold: number
  needsRecook: boolean
  stockStatus?: string
}

export const getCookingProducts = (auth: AuthContext) =>
  callSecure<{ items: CookingProduct[]; reportDate?: string }>('getCookingProductsSecure', {}, auth)

export interface BatchRequestOutcome {
  done?: string[]
  stillOpen?: { productCode: string; remaining: number; threshold: number }[]
}
export const submitCookingBatch = (
  p: { startTime: string; endTime: string; notes?: string; lines: { productCode: string; qty: number }[] },
  auth: AuthContext,
) =>
  callSecure<{ cookingId?: string; saved?: unknown[]; requests?: BatchRequestOutcome | null }>(
    'submitCookingBatchSecure',
    { ...p, clientRequestId: `cook-${Date.now()}`, deviceInfo: navigator.userAgent.slice(0, 80) },
    auth,
  )

export const getCookRequests = (auth: AuthContext) =>
  callSecure<{ open: CookRequest[]; recentDone: CookRequest[]; openCount: number }>('getCookRequestsSecure', {}, auth)

export const updateCookRequestStatus = (requestId: string, status: string, auth: AuthContext) =>
  callSecure('updateCookRequestStatusSecure', { requestId, status }, auth)

export const getCookingHistory = (
  p: { startDate?: string; endDate?: string; productFilter?: string },
  auth: AuthContext,
) => callSecure<{ rows: CookingHistoryRow[] }>('getCookingHistorySecure', p, auth)

export const getCookingTodayReport = (reportDate: string | undefined, auth: AuthContext) =>
  callSecure<{ items: TodayReportItem[]; needsRecookCount: number; reportDate?: string; asOf?: string }>(
    'getCookingTodayReportSecure',
    reportDate ? { reportDate } : {},
    auth,
  )

// ---------- Cooking audit (server-computed; display only) ----------
export interface CookingAuditEpisode {
  productCode: string
  name: string
  day: string
  soldOutAt: string
  cookStartAt: string
  readyAt: string
  restocked: boolean
  /** Sold out → next batch ready. */
  waitMin: number | null
  /** Sold out → cooking started (negative = started before it ran out). */
  reactionMin: number | null
  cookMin: number | null
  cookedQty: number
  chef: string
  /** Missed orders (sold-out lines at checkout) during the gap. */
  turnedAway: number
  /** Sales recorded while stock was 0 — usually a batch that wasn't logged. */
  salesWhileOut: number
  ratePerHour: number
}

export interface CookingAuditProduct {
  productCode: string
  name: string
  sellOuts: number
  restocked: number
  notRestocked: number
  avgWaitMin: number | null
  maxWaitMin: number | null
  totalWaitMin: number
  avgReactionMin: number | null
  avgCookMin: number | null
  batches: number
  turnedAway: number
  salesWhileOut: number
  ratePerHour: number | null
  recookThreshold: number
  suggestedThreshold: number | null
  raiseThreshold: boolean
}

export interface CookingAudit {
  outlet: string
  startDate: string
  endDate: string
  episodes: CookingAuditEpisode[]
  products: CookingAuditProduct[]
  totals: {
    sellOuts: number
    notRestocked: number
    avgWaitMin: number | null
    maxWaitMin: number | null
    turnedAway: number
    productsToRaise: number
  }
  settings: { rateWindowMin: number; bufferMin: number }
}

export const getCookingAudit = (startDate: string, endDate: string, auth: AuthContext) =>
  api.cookingAudit<CookingAudit>(startDate, endDate, auth)

// ── Kitchen Report for WhatsApp ──
export function formatKitchenReportForWhatsApp(items: TodayReportItem[], asOf?: string): string {
  const time = asOf || new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })
  const needsRecook = items.filter((i) => i.needsRecook)

  let message = `🍳 *Kitchen Report* - ${time}\n\n`

  if (needsRecook.length > 0) {
    message += `⚠️ *Items to Recook:*\n`
    needsRecook.forEach((item) => {
      message += `• ${item.name}: ${item.remaining}/${item.recookThreshold}\n`
    })
    message += `\n`
  }

  message += `📊 *Stock Status:*\n`
  const byCategory = new Map<string, TodayReportItem[]>()
  items.forEach((item) => {
    const cat = item.category || 'Other'
    if (!byCategory.has(cat)) byCategory.set(cat, [])
    byCategory.get(cat)!.push(item)
  })

  byCategory.forEach((categoryItems, category) => {
    message += `\n*${category}:*\n`
    categoryItems.forEach((item) => {
      const status = item.needsRecook ? '🔴' : item.remaining <= item.recookThreshold ? '🟡' : '🟢'
      message += `${status} ${item.name}: Cooked ${item.cookedToday ?? 0} | Sold ${item.soldToday ?? 0} | Left ${item.remaining}\n`
    })
  })

  return message
}

export function openWhatsAppWithMessage(message: string): void {
  const encoded = encodeURIComponent(message)
  const whatsappUrl = `https://wa.me/?text=${encoded}`
  window.open(whatsappUrl, '_blank')
}

