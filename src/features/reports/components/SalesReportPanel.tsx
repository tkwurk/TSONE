import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { currencyOf, sumByCurrency, type CurrencyTotal } from '@/lib/currency'
import { addDays, fmtTimeOnly, localDate } from '@/lib/dates'
import type { AuthContext } from '@/services/api'
import { Button, CsvExportButton, DataTable, Field, FormRow, Notice, Panel, Select, Stats, SubTabs, TextInput } from '@/components/ui'
import { fetchPaymentMethods } from '@/features/checkout/api'
import type { PaymentMethod } from '@/features/checkout/types'
import './salesReport.css'
import { useI18n } from '@/i18n'
import { changeOrderPayment, fetchOrderLines, fetchSalesSummary, formatSalesReportForWhatsApp, openWhatsAppWithMessage, salesKeyFigures, type OrderLine, type SalesSummary } from '../reportsApi'

type View = 'products' | 'lines'
const today = () => localDate()
/** "251225-0012-003" → "251225-0012" (all lines of one checkout share it). */
const baseOrder = (n: unknown) => String(n ?? '').replace(/-\d{3}$/, '')
const isCash = (p: unknown) => /^(cash|tunai)$/i.test(String(p ?? '').trim())
/** Methods a Cash order can be switched to (the server re-checks). */
const switchable = (m: PaymentMethod) => !/^(cash|tunai|partial|split|free)$/i.test(m.name.trim())

/** Daily sales — mirrors ui_showSalesSummary.html / ui_index.html (getSalesSummaryByDate + getOrderLinesByDate). */
export function SalesReportPanel({ auth }: { auth: AuthContext }) {
  const { t, fmtMoney, fmtTotals, fmtNum } = useI18n()
  const productsRef = useRef<HTMLDivElement>(null)
  const [date, setDate] = useState(today)
  const [view, setView] = useState<View>('products')
  const [summary, setSummary] = useState<SalesSummary | null>(null)
  const [lines, setLines] = useState<OrderLine[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [productSearch, setProductSearch] = useState('')
  const [selected, setSelected] = useState<OrderLine | null>(null)
  const [methods, setMethods] = useState<PaymentMethod[] | null>(null)
  const [changeTo, setChangeTo] = useState('')
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ tone: 'info' | 'warn' | 'error'; text: string } | null>(null)
  /** The day once per currency, the main currency first. Amounts are never added across them. */
  const perCurrency = useMemo(() => (summary ? [summary, ...(summary.currencies ?? [])] : []), [summary])
  const isToday = date === today()
  const orderLines = selected ? lines.filter((l) => baseOrder(l.orderNumber) === baseOrder(selected.orderNumber)) : []
  const orderTotal = orderLines.reduce((sum, l) => sum + (Number(l.lineTotal ?? l.total) || 0), 0)

  const openLine = (line: OrderLine) => {
    setMsg(null)
    if (!isCash(line.payment)) {
      setSelected(null)
      setMsg({ tone: 'warn', text: `${t('sales.clickToChange')} (${line.payment || '—'})` })
      return
    }
    setSelected(line)
    setChangeTo('')
    if (!methods) {
      fetchPaymentMethods(auth).then((list) => {
        const options = (list ?? []).filter(switchable)
        setMethods(options)
        setChangeTo((current) => current || options[0]?.name || '')
      })
    } else {
      setChangeTo(methods[0]?.name ?? '')
    }
  }

  const savePayment = async () => {
    if (!selected || !changeTo) return
    setSaving(true)
    setMsg(null)
    try {
      const r = await changeOrderPayment(auth, selected, changeTo)
      const fill = (key: string, vars: Record<string, string>) =>
        Object.entries(vars).reduce((s, [k, v]) => s.split(`{${k}}`).join(v), t(key))
      let text = fill('sales.paymentChanged', { order: r.orderNumber, lines: String(r.lines), total: fmtMoney(r.total, r.currency), method: r.method })
      if (r.deposited > 0) text += ' ' + fill('sales.depositAdded', { method: r.method, amount: fmtMoney(r.deposited, r.currency) })
      setMsg({ tone: 'info', text })
      setSelected(null)
      load()
    } catch (err) {
      setMsg({ tone: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setSaving(false)
    }
  }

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
    const rows: { name: string; qty: number; total: number; category: string; currency: string }[] = []
    for (const s of perCurrency) {
      for (const [category, items] of Object.entries(s.summary ?? {})) {
        if (!items || typeof items !== 'object') continue
        for (const [key, rec] of Object.entries(items)) {
          const name =
            rec?.itemName || (key.includes('_') ? key.split('_').slice(1).join('_').replace(/_/g, ' ') : key)
          rows.push({ name, qty: Number(rec?.qty) || 0, total: Number(rec?.sales) || 0, category, currency: s.currency ?? '' })
        }
      }
    }
    return rows.sort((a, b) => a.currency.localeCompare(b.currency) || b.total - a.total)
  }, [perCurrency])

  /** Display grouping only — categories and products by sales desc, main-currency sales first. */
  const categoryGroups = useMemo(() => {
    const q = productSearch.trim().toLowerCase()
    const visible = q
      ? products.filter((p) => p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q))
      : products
    const groups = new Map<string, { category: string; rows: typeof visible; qty: number; totals: CurrencyTotal[] }>()
    for (const row of visible) {
      const category = row.category || t('stock.uncategorized')
      let group = groups.get(category)
      if (!group) groups.set(category, (group = { category, rows: [], qty: 0, totals: [] }))
      group.rows.push(row)
      group.qty += row.qty
    }
    const list = Array.from(groups.values())
    for (const g of list) g.totals = sumByCurrency(g.rows, (r) => r.total, (r) => r.currency)
    const first = (g: { totals: CurrencyTotal[] }) => g.totals[0]
    return list.sort((a, b) => first(a).currency.localeCompare(first(b).currency) || first(b).total - first(a).total)
  }, [products, productSearch, t])

  const shift = (days: number) => setDate(addDays(date, days))

  const figureGroups = useMemo(
    () =>
      perCurrency.map((s) => ({
        code: currencyOf(s.currency).code,
        cash: s.cash,
        figures: salesKeyFigures(s, t, (n) => fmtMoney(n, s.currency), fmtNum),
        money: (n: number) => fmtMoney(n, s.currency),
      })),
    [perCurrency, t, fmtMoney, fmtNum],
  )

  const handleShareWhatsApp = () => {
    if (!summary) return
    openWhatsAppWithMessage(formatSalesReportForWhatsApp(date, figureGroups, auth.outlet))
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

      {figureGroups.map(({ code, cash, figures, money }) => (
        <section key={code} aria-label={code}>
          {figureGroups.length > 1 && <h3>{code}</h3>}
          <Stats items={figures} />
          {cash && (
            <p className="muted">
              Cash In Hand = {t('shift.cashSales')} {money(cash.cashSales)}
              {' − '}{t('shift.cashExpenses')} {money(cash.cashExpenses)}
              {' − '}{t('shift.cashPurchases')} {money(cash.cashPurchases)}
              {' − '}{t('shift.cashDeposits')} {money(cash.cashDeposits)}
              {cash.cashExchanged ? ` + ${t('exch.netShort')} ${money(cash.cashExchanged)}` : ''}
              {cash.stale ? ` · ${t('cashDaily.stale')}` : ''}
            </p>
          )}
        </section>
      ))}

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
                          <span className="table-group-sub"> — {fmtTotals(group.totals)} · {fmtNum(group.qty)}</span>
                        </td>
                      </tr>
                      {group.rows.map((r) => (
                        <tr key={`${group.category}:${r.currency}:${r.name}`}>
                          <td>{r.name}</td>
                          <td style={{ textAlign: 'right' }}>{fmtNum(r.qty)}</td>
                          <td style={{ textAlign: 'right' }}>{fmtMoney(r.total, r.currency)}</td>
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
      {view === 'lines' && isToday && <p className="muted">{t('sales.clickToChange')}</p>}
      {view === 'lines' && msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {view === 'lines' && selected && isToday && (
        <section className="sales-payment-editor" aria-label={t('sales.changePayment')}>
          <h3>{t('sales.changePayment')}</h3>
          <p>
            <strong>{t('sales.order')} {baseOrder(selected.orderNumber)}</strong>
            {' · '}{fmtTimeOnly(selected.timestamp ?? selected.time)}
            {' · '}{fmtMoney(orderTotal, selected.currency)}
            {' · '}{t('checkout.payment')}: <strong>{selected.payment}</strong>
          </p>
          <ul className="sales-payment-editor__lines">
            {orderLines.map((l) => (
              <li key={String(l.rowIndex ?? l.orderNumber)}>
                {fmtNum(Number(l.qty) || 0)} × {String(l.productName ?? l.product ?? l.name ?? '')} — {fmtMoney(Number(l.lineTotal ?? l.total) || 0, l.currency)}
              </li>
            ))}
          </ul>
          <p className="muted">{t('sales.wholeOrder')}</p>
          {methods === null ? (
            <p className="muted">{t('common.loading')}</p>
          ) : methods.length === 0 ? (
            <Notice tone="warn">{t('sales.noMethods')}</Notice>
          ) : (
            <FormRow>
              <Field label={t('sales.changeTo')}>
                <Select value={changeTo} onChange={(e) => setChangeTo(e.target.value)} disabled={saving}>
                  {methods.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
                </Select>
              </Field>
            </FormRow>
          )}
          <div className="actions">
            <Button onClick={savePayment} disabled={saving || !changeTo}>
              {saving ? t('common.loading') : t('common.save')}
            </Button>
            <Button variant="ghost" onClick={() => setSelected(null)} disabled={saving}>{t('common.cancel')}</Button>
          </div>
        </section>
      )}
      {view === 'lines' && (
        <DataTable
          exportName="sales-lines"
          rows={lines as unknown as Record<string, unknown>[]}
          rowKey={(r, i) => String(r.rowIndex ?? i)}
          onRowClick={isToday ? (r) => openLine(r as OrderLine) : undefined}
          activeRowKey={selected?.rowIndex != null ? String(selected.rowIndex) : undefined}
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
              render: (r) => fmtMoney(Number(r.lineTotal ?? r.total) || 0, (r as OrderLine).currency),
            },
            { key: 'payment', label: t('checkout.payment'), sortable: true },
            { key: 'username', label: t('kitchen.by'), sortable: true },
          ]}
        />
      )}
    </Panel>
  )
}
