import { useCallback, useEffect, useState } from 'react'
import type { AuthContext } from '@/services/api'
import { Badge, Button, DataTable, Field, FormRow, Notice, Panel, Select, Stats, SubTabs } from '@/components/ui'
import { useI18n } from '@/i18n'
import { cleanSum, currencyOf } from '@/lib/currency'
import { localDate } from '@/lib/dates'
import { fetchPnl, type PnlBundle } from '../reportsApi'

type View = 'monthly' | 'daily' | 'category'

/** A report's totals for the year (display only). */
function yearTotals(b: PnlBundle) {
  const sum = (k: 'sales' | 'purchases' | 'expenses') => cleanSum((b.monthly ?? []).reduce((a, m) => a + m[k], 0), b.currency)
  const [sales, purchases, expenses] = [sum('sales'), sum('purchases'), sum('expenses')]
  return { sales, purchases, expenses, profit: cleanSum(sales - purchases - expenses, b.currency) }
}

/** Profit & Loss — monthly / daily / by-category views of getPnLBundle, one per currency. */
export function PnlPanel({ auth }: { auth: AuthContext }) {
  const { t, fmtMoney, fmtNum } = useI18n()
  const thisYear = Number(localDate().slice(0, 4))
  const [year, setYear] = useState(thisYear)
  const [view, setView] = useState<View>('monthly')
  /** Currency of the tables; '' = the main currency. */
  const [currency, setCurrency] = useState('')
  const [report, setReport] = useState<PnlBundle | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    const r = await fetchPnl(year, auth)
    setLoading(false)
    if (r.error) setError(r.error)
    setReport(r.data)
  }, [auth, year])

  useEffect(() => {
    load()
  }, [load])

  /** One report per currency, the main currency first. Amounts are never added across them. */
  const bundles = report ? [report, ...(report.currencies ?? [])] : []
  const bundle = bundles.find((b) => (b.currency ?? '') === currency) ?? report
  const several = bundles.length > 1
  const code = currencyOf(bundle?.currency).code
  const exportName = (name: string) => (several ? `${name}-${code}` : name)
  const monthly = bundle?.monthly ?? []

  const money = (k: string) => (r: Record<string, unknown>) => fmtMoney(Number(r[k]) || 0, bundle?.currency)
  const profitCell = (r: Record<string, unknown>) => {
    const p = Number(r.profit) || 0
    return <Badge tone={p >= 0 ? 'ok' : 'bad'}>{fmtMoney(p, bundle?.currency)}</Badge>
  }

  return (
    <Panel title={`📈 ${t('nav.profitLoss')}`}>
      <FormRow>
        <Field label={t('pnl.year')}>
          <Select value={year} onChange={(e) => setYear(Number(e.target.value))}>
            {[thisYear, thisYear - 1, thisYear - 2].map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </Select>
        </Field>
        <div className="actions" style={{ alignSelf: 'end' }}>
          <Button variant="ghost" onClick={load} disabled={loading}>
            {loading ? t('common.loading') : '↻'}
          </Button>
        </div>
      </FormRow>
      {error && <Notice tone="error">{error}</Notice>}

      {bundles.map((b) => {
        const name = currencyOf(b.currency).code
        const y = yearTotals(b)
        return (
          <section key={name} aria-label={name}>
            {several && <h3>{name}</h3>}
            <Stats
              items={[
                { label: t('pnl.sales'), value: fmtMoney(y.sales, b.currency) },
                { label: t('pnl.purchases'), value: fmtMoney(y.purchases, b.currency) },
                { label: t('pnl.expenses'), value: fmtMoney(y.expenses, b.currency) },
                { label: t('pnl.profit'), value: fmtMoney(y.profit, b.currency), tone: y.profit >= 0 ? 'ok' : 'bad' },
              ]}
            />
          </section>
        )
      })}

      {several && (
        <SubTabs
          tabs={bundles.map((b) => ({ id: b.currency ?? '', label: currencyOf(b.currency).code }))}
          active={bundle?.currency ?? ''}
          onChange={setCurrency}
        />
      )}

      <SubTabs
        tabs={[
          { id: 'monthly', label: t('pnl.monthly') },
          { id: 'daily', label: t('pnl.daily') },
          { id: 'category', label: t('pnl.byCategory') },
        ]}
        active={view}
        onChange={setView}
      />

      {view === 'monthly' && (
        <DataTable
          exportName={exportName('profit-loss-monthly')}
          rows={monthly as unknown as Record<string, unknown>[]}
          rowKey={(r, i) => String(r.label ?? i)}
          empty={loading ? t('common.loading') : t('pnl.none')}
          columns={[
            { key: 'label', label: t('inv.month'), render: (r) => <>{String(r.label)}{r.isPartial ? <span className="muted"> ({t('pnl.partial')})</span> : null}</> },
            { key: 'sales', label: t('pnl.sales'), align: 'right', render: money('sales') },
            { key: 'purchases', label: t('pnl.purchases'), align: 'right', render: money('purchases') },
            { key: 'expenses', label: t('pnl.expenses'), align: 'right', render: money('expenses') },
            { key: 'profit', label: t('pnl.profit'), align: 'right', render: profitCell },
          ]}
        />
      )}
      {view === 'daily' && (
        <DataTable
          exportName={exportName('profit-loss-daily')}
          rows={[...(bundle?.daily ?? [])].reverse() as unknown as Record<string, unknown>[]}
          rowKey={(r, i) => String(r.date ?? i)}
          empty={loading ? t('common.loading') : t('pnl.none')}
          columns={[
            { key: 'date', label: t('kitchen.date') },
            { key: 'sales', label: t('pnl.sales'), align: 'right', render: money('sales') },
            { key: 'purchases', label: t('pnl.purchases'), align: 'right', render: money('purchases') },
            { key: 'expenses', label: t('pnl.expenses'), align: 'right', render: money('expenses') },
            { key: 'profit', label: t('pnl.profit'), align: 'right', render: profitCell },
          ]}
        />
      )}
      {view === 'category' && (
        <DataTable
          exportName={exportName('profit-loss-category')}
          rows={(bundle?.category?.categories ?? []) as unknown as Record<string, unknown>[]}
          rowKey={(r) => String(r.category)}
          empty={loading ? t('common.loading') : t('pnl.none')}
          columns={[
            { key: 'category', label: t('inv.category') },
            { key: 'sales', label: t('pnl.sales'), align: 'right', render: money('sales') },
            { key: 'salesPct', label: '%', align: 'right', render: (r) => `${fmtNum(Number(r.salesPct) || 0)}%` },
            { key: 'purchases', label: t('pnl.purchases'), align: 'right', render: money('purchases') },
            { key: 'expenses', label: t('pnl.expenses'), align: 'right', render: money('expenses') },
            { key: 'profit', label: t('pnl.profit'), align: 'right', render: profitCell },
          ]}
        />
      )}
    </Panel>
  )
}
