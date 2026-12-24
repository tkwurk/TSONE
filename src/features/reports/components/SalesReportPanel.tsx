import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { addDays, fmtTimeOnly, localDate } from '@/lib/dates'
import type { AuthContext } from '@/services/api'
import { Button, CsvExportButton, DataTable, Field, FormRow, Notice, Panel, Stats, SubTabs, TextInput } from '@/components/ui'
import { useI18n } from '@/i18n'
import { fetchOrderLines, fetchSalesSummary, formatSalesReportForWhatsApp, openWhatsAppWithMessage, type OrderLine, type SalesSummary } from '../reportsApi'

type View = 'products' | 'lines'
const today = () => localDate()

/** Daily sales — mirrors ui_showSalesSummary.html / ui_index.html (getSalesSummaryByDate + getOrderLinesByDate). */
export function SalesReportPanel({ auth }: { auth: AuthContext }) {
  const { t, fmtMoney, fmtNum } = useI18n()
  const productsRef = useRef<HTMLDivElement>(null)
  const [date, setDate] = useState(today)
  const [view, setView] = useState<View>('products')
  const [summary, setSummary] = useState<SalesSummary | null>(null)
  const [lines, setLines] = useState<OrderLine[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [productSearch, setProductSearch] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    const [s, l] = await Promise.all([fetchSalesSummary(date, auth), fetchOrderLines(date, auth)])
    setLoading(false)
    if (!s) setError(t('sales.failed'))
    setSummary(s)
    setLines(l)
  }, [auth, date, t])

  useEffect(() => {
    load()
  }, [load])

  const products = useMemo(() => {
    const s = summary?.summary ?? {}
    const rows: { name: string; qty: number; total: number; category: string }[] = []
    for (const [category, items] of Object.entries(s)) {
      if (!items || typeof items !== 'object') continue
      for (const [key, rec] of Object.entries(items)) {
        const name =
          rec?.itemName || (key.includes('_') ? key.split('_').slice(1).join('_').replace(/_/g, ' ') : key)
        rows.push({ name, qty: Number(rec?.qty) || 0, total: Number(rec?.sales) || 0, category })
      }
    }
    return rows.sort((a, b) => b.total - a.total)
  }, [summary])

  /** Display grouping only — categories by sales desc, products by sales desc. */
  const categoryGroups = useMemo(() => {
    const q = productSearch.trim().toLowerCase()
    const visible = q
      ? products.filter((p) => p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q))
      : products
    const groups = new Map<string, { category: string; rows: typeof visible; qty: number; total: number }>()
    for (const row of visible) {
      const category = row.category || t('stock.uncategorized')
      let group = groups.get(category)
      if (!group) groups.set(category, (group = { category, rows: [], qty: 0, total: 0 }))
      group.rows.push(row)
      group.qty += row.qty
      group.total += row.total
    }
    return Array.from(groups.values()).sort((a, b) => b.total - a.total)
  }, [products, productSearch, t])

  const shift = (days: number) => setDate(addDays(date, days))

  const handleShareWhatsApp = () => {
    if (!summary) return
    const message = formatSalesReportForWhatsApp(date, summary, fmtMoney)
    openWhatsAppWithMessage(message)
  }

  return (
    <Panel title={`💹 ${t('nav.salesSummary')}`}>
      <FormRow>
        <Field label={t('kitchen.date')}>
          <TextInput type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <div className="actions" style={{ alignSelf: 'end' }}>
          <Button variant="ghost" onClick={() => shift(-1)}>‹</Button>
          <Button variant="ghost" onClick={() => setDate(today())}>{t('sales.today')}</Button>
          <Button variant="ghost" onClick={() => shift(1)}>›</Button>
          <Button variant="ghost" onClick={load} disabled={loading}>
            {loading ? t('common.loading') : '↻'}
          </Button>
          <Button onClick={handleShareWhatsApp} disabled={!summary}>
            📲 WhatsApp
          </Button>
        </div>
      </FormRow>
      {error && <Notice tone="error">{error}</Notice>}

      {summary && (
        <Stats
          items={[
            { label: t('dep.totalSales'), value: fmtMoney(summary.totalSales), tone: 'ok' },
            ...(summary.totalDiscounts > 0 ? [{ label: 'Net Sales', value: fmtMoney(summary.totalSales - summary.totalDiscounts), tone: 'ok' as const }] : []),
            // Net values by payment method
            ...Object.entries(summary.netSalesByPaymentMethod || {})
              .sort(([methodA], [methodB]) => {
                // Sort: Cash first, then others alphabetically
                if (methodA === 'Cash') return -1
                if (methodB === 'Cash') return 1
                return methodA.localeCompare(methodB)
              })
              .map(([method, data]) => {
                const typedData = data as { gross: number; discount: number; net: number }
                return { label: `${method} (Net)`, value: fmtMoney(typedData.net), tone: 'ok' as const }
              }),
            // Cash in hand calculation
            {
              label: 'Cash In Hand',
              value: fmtMoney((summary.netSalesByPaymentMethod?.['Cash']?.net ?? 0) - (summary.cashPurchases ?? 0)),
              tone: 'ok' as const
            },
            // Gross and Discount for each method
            ...Object.entries(summary.netSalesByPaymentMethod || {})
              .sort(([methodA], [methodB]) => {
                if (methodA === 'Cash') return -1
                if (methodB === 'Cash') return 1
                return methodA.localeCompare(methodB)
              })
              .flatMap(([method, data]) => {
                const typedData = data as { gross: number; discount: number; net: number }
                const hasDiscount = typedData.discount > 0
                const items: { label: string; value: string; tone?: 'ok' | 'bad' }[] = []
                items.push({ label: `${method} (Gross)`, value: fmtMoney(typedData.gross) })
                if (hasDiscount) {
                  items.push({ label: `${method} (Discount)`, value: `−${fmtMoney(typedData.discount)}`, tone: 'bad' })
                }
                return items
              }),
            { label: 'Cash Purchases', value: fmtMoney(summary.cashPurchases ?? 0) },
            { label: t('sales.orders'), value: fmtNum(summary.ordersCount) },
            { label: t('dep.totalDeposits'), value: fmtMoney(summary.totalDeposits) },
            { label: t('sales.missed'), value: `${fmtNum(summary.missedOrdersCount)} · ${fmtMoney(summary.missedOrdersTotal)}`, tone: summary.missedOrdersCount ? ('bad' as const) : undefined },
          ]}
        />
      )}

      <SubTabs
        tabs={[
          { id: 'products', label: t('sales.byProduct') },
          { id: 'lines', label: `${t('sales.lines')} (${lines.length})` },
        ]}
        active={view}
        onChange={setView}
      />

      {view === 'products' && (
        <div ref={productsRef}>
          <div className="table-toolbar">
            <input
              className="table-filter"
              type="search"
              value={productSearch}
              placeholder={t('sales.filter')}
              onChange={(e) => setProductSearch(e.target.value)}
            />
            <CsvExportButton target={productsRef} name="sales-products" disabled={categoryGroups.length === 0} />
          </div>
          {categoryGroups.length === 0 ? (
            <p className="muted">{loading ? t('common.loading') : t('sales.none')}</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{t('purch.product')}</th>
                    <th style={{ textAlign: 'right' }}>{t('purch.qty')}</th>
                    <th style={{ textAlign: 'right' }}>{t('inv.total')}</th>
                  </tr>
                </thead>
                <tbody>
                  {categoryGroups.map((group) => (
                    <Fragment key={group.category}>
                      <tr>
                        <td colSpan={3} className="table-group-header" data-csv={group.category}>
                          {group.category}
                          <span className="table-group-sub"> — {fmtMoney(group.total)} · {fmtNum(group.qty)}</span>
                        </td>
                      </tr>
                      {group.rows.map((r) => (
                        <tr key={`${group.category}:${r.name}`}>
                          <td>{r.name}</td>
                          <td style={{ textAlign: 'right' }}>{fmtNum(r.qty)}</td>
                          <td style={{ textAlign: 'right' }}>{fmtMoney(r.total)}</td>
                        </tr>
                      ))}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {view === 'lines' && (
        <DataTable
          exportName="sales-lines"
          rows={lines as unknown as Record<string, unknown>[]}
          rowKey={(_, i) => String(i)}
          empty={loading ? t('common.loading') : t('sales.none')}
          defaultSort={{ key: 'time', dir: 'asc' }}
          filterable
          filterPlaceholder={t('sales.filter')}
          columns={[
            {
              key: 'time',
              label: t('kitchen.when'),
              sortable: true,
              sortValue: (r) => String(r.time ?? r.timestamp ?? ''),
              filterValue: (r) => fmtTimeOnly(r.time ?? r.timestamp),
              render: (r) => fmtTimeOnly(r.time ?? r.timestamp),
            },
            { key: 'orderNumber', label: t('orders.col.order'), sortable: true },
            {
              key: 'product',
              label: t('purch.product'),
              sortable: true,
              sortValue: (r) => String(r.productName ?? r.product ?? r.name ?? ''),
              filterValue: (r) => String(r.productName ?? r.product ?? r.name ?? ''),
              render: (r) => String(r.productName ?? r.product ?? r.name ?? ''),
            },
            { key: 'category', label: t('inv.category'), sortable: true },
            { key: 'qty', label: t('purch.qty'), align: 'right', sortable: true },
            {
              key: 'total',
              label: t('inv.total'),
              align: 'right',
              sortable: true,
              sortValue: (r) => Number(r.lineTotal ?? r.total) || 0,
              render: (r) => fmtMoney(Number(r.lineTotal ?? r.total) || 0),
            },
            { key: 'payment', label: t('checkout.payment'), sortable: true },
            { key: 'username', label: t('kitchen.by'), sortable: true },
          ]}
        />
      )}
    </Panel>
  )
}
