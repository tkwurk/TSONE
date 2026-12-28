import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, CsvExportButton, DataTable, Field, FormRow, Notice, Panel, Select, Stats, TextInput } from '@/components/ui'
import type { Column } from '@/components/ui/DataTable'
import type { AuthContext } from '@/services/api'
import { useI18n } from '@/i18n'
import { sumByCurrency } from '@/lib/currency'
import { addDays, fmtDateOnly, fmtDateTime, localDate, localDateTime } from '@/lib/dates'
import { changePurchaseAccount, fetchPurchaseHistory, type PurchaseHistory, type PurchaseHistoryFilters, type PurchaseHistoryGrouping, type PurchaseHistoryRow } from '../api'

/** One total per currency; amounts in different currencies are never added together. */
const totalsOf = (rows: PurchaseHistoryRow[]) => sumByCurrency(rows, (r) => r.total, (r) => r.currency)

/** Business-timezone YYYY-MM for a purchase timestamp. */
function purchaseMonthKey(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value ?? ''))
  if (Number.isNaN(date.getTime())) return ''
  return localDateTime(date).slice(0, 7)
}

export function PurchasingHistoryPanel({ auth, local }: { auth: AuthContext; local: boolean }) {
  const historyRef = useRef<HTMLDivElement>(null)
  const { t, fmtMoney, fmtTotals, fmtNum } = useI18n()
  const [groupBy, setGroupBy] = useState<PurchaseHistoryGrouping>('none')
  /** Empty = all months; otherwise YYYY-MM in the business timezone. */
  const [month, setMonth] = useState(() => localDate().slice(0, 7))
  const [draftFilters, setDraftFilters] = useState<PurchaseHistoryFilters>({})
  const [filters, setFilters] = useState<PurchaseHistoryFilters>({})
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ key: string; data?: PurchaseHistory; error?: string } | null>(null)
  const requestKey = JSON.stringify([auth.username, auth.deviceId, auth.outlet, local, groupBy, revision])
  const current = result?.key === requestKey ? result : null
  const history = current?.data
  const error = current?.error
  const loading = !current
  const [selected, setSelected] = useState<PurchaseHistoryRow | null>(null)
  const [moveTo, setMoveTo] = useState('')
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ tone: 'info' | 'error'; text: string } | null>(null)
  const accounts = history?.accounts ?? []

  const openRow = (row: PurchaseHistoryRow) => {
    setSelected(row)
    setMoveTo(row.account)
    setMsg(null)
  }
  const saveAccount = async () => {
    if (!selected || !moveTo || moveTo === selected.account) return
    setSaving(true)
    setMsg(null)
    try {
      const r = await changePurchaseAccount(auth, local, selected, moveTo)
      const text = t('purch.moved').replace('{product}', selected.product).replace('{from}', r.previousAccount || '—').replace('{to}', r.account)
      setMsg({ tone: 'info', text: r.accountType.toLowerCase() === 'investment' ? `${text} ${t('purch.movedInvestment')}` : text })
      setSelected(null)
      setRevision((n) => n + 1)
    } catch (err) {
      setMsg({ tone: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    let active = true
    fetchPurchaseHistory(auth, local, groupBy)
      .then((data) => { if (active) setResult({ key: requestKey, data }) })
      .catch((err: unknown) => {
        if (active) setResult({ key: requestKey, error: err instanceof Error ? err.message : String(err) })
      })
    return () => { active = false }
  }, [auth, local, groupBy, requestKey])

  const displayed = useMemo(() => {
    if (!history) return null
    const activeFilters = Object.entries(filters)
      .map(([key, value]) => [key, value.trim().toLowerCase()] as const)
      .filter(([, value]) => value)

    const groups = history.groups.map((group) => {
      const rows = group.rows.filter((row) => {
        if (month && purchaseMonthKey(row.date) !== month) return false
        if (!activeFilters.length) return true
        return activeFilters.every(([key, query]) => {
          const values = [String(row[key] ?? '')]
          if (key === 'date') {
            values.push(fmtDateTime(row.date))
            const date = new Date(row.date)
            if (!Number.isNaN(date.getTime())) {
              const [day, time] = localDateTime(date).split('T')
              const [year, monthPart, dayOfMonth] = day.split('-')
              values.push(day, `${dayOfMonth}/${monthPart}/${year}`, `${monthPart}/${dayOfMonth}/${year}`, time)
            }
          } else if (key === 'pstatus') {
            if (row.pstatus.toUpperCase() === 'ORDERED') values.push('Ordered', 'Dipesan')
            if (row.pstatus.toUpperCase() === 'RECEIVED') values.push('Received', 'Diterima')
          } else if (key === 'qty' || key === 'rquantity') {
            values.push(fmtNum(Number(row[key])))
          } else if (key === 'price' || key === 'total') {
            values.push(fmtMoney(Number(row[key]), row.currency))
          }
          return values.some((value) => value.toLowerCase().includes(query))
        })
      })
      return { ...group, rows, totals: totalsOf(rows) }
    }).filter((group) => group.rows.length > 0)
    return {
      groups,
      count: groups.reduce((count, group) => count + group.rows.length, 0),
      totals: totalsOf(groups.flatMap((group) => group.rows)),
    }
  }, [history, filters, month, fmtMoney, fmtNum])

  const columns: Column<PurchaseHistoryRow>[] = [
    { key: 'date', label: t('kitchen.when'), sortable: true, render: (r) => fmtDateTime(r.date),
      sortValue: (r) => new Date(r.date).getTime() || 0 },
    { key: 'product', label: t('purch.product'), sortable: true },
    { key: 'qty', label: t('purch.qty'), align: 'right', sortable: true, render: (r) => fmtNum(r.qty) },
    { key: 'unit', label: t('purch.unit'), sortable: true },
    { key: 'price', label: t('purch.unitPrice'), align: 'right', sortable: true, render: (r) => fmtMoney(r.price, r.currency) },
    { key: 'total', label: t('checkout.total'), align: 'right', sortable: true, render: (r) => fmtMoney(r.total, r.currency) },
    { key: 'account', label: t('purch.colAccount'), sortable: true },
    { key: 'payment', label: t('pay.method'), sortable: true },
    { key: 'username', label: t('purch.purchasedBy'), sortable: true },
    { key: 'pstatus', label: t('purch.status'), sortable: true,
      render: (r) => r.pstatus === 'ORDERED' ? t('purch.ordered') : r.pstatus === 'RECEIVED' ? t('purch.received') : r.pstatus },
    { key: 'rquantity', label: t('purch.receivedQty'), align: 'right', sortable: true, render: (r) => fmtNum(r.rquantity) },
  ]

  const columnFilters = {
    values: draftFilters,
    onChange: (key: string, value: string) => setDraftFilters((previous) => ({ ...previous, [key]: value })),
    label: (label: ReactNode) => `${t('purch.filterColumn')} ${String(label)}`,
  }
  const applyFilters = () => setFilters({ ...draftFilters })
  const clearFilters = () => {
    setDraftFilters({})
    setFilters({})
    setMonth(localDate().slice(0, 7))
  }

  return (
    <Panel title={t('purch.history')}>
      <FormRow>
        <Field label={t('purch.month')}>
          <TextInput
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            aria-label={t('purch.month')}
          />
        </Field>
        <Field label={t('purch.groupBy')}>
          <Select value={groupBy} onChange={(e) => setGroupBy(e.target.value as PurchaseHistoryGrouping)}>
            <option value="none">{t('purch.allPurchases')}</option>
            <option value="product">{t('purch.byProduct')}</option>
            <option value="week">{t('purch.byWeek')}</option>
          </Select>
        </Field>
      </FormRow>
      <div className="actions">
        <Button variant="ghost" onClick={() => setMonth('')} disabled={loading || !month}>
          {t('purch.allMonths')}
        </Button>
        <Button onClick={applyFilters} disabled={loading}>{t('purch.applyFilters')}</Button>
        <Button variant="ghost" onClick={clearFilters} disabled={loading}>{t('purch.clearFilters')}</Button>
        <Button variant="ghost" onClick={() => setRevision((n) => n + 1)} disabled={loading}>
          {t('purch.refresh')}
        </Button>
        <CsvExportButton target={historyRef} name={local ? 'local-purchase-history' : 'purchase-history'} disabled={!displayed?.count} />
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {selected && (
        <section className="purch-account-editor" aria-label={t('purch.changeAccount')}>
          <h3>{t('purch.changeAccount')}</h3>
          <p>
            <strong>{selected.product}</strong>
            {' · '}{fmtDateTime(selected.date)}
            {' · '}{fmtNum(selected.qty)} {selected.unit}
            {' · '}{fmtMoney(selected.total, selected.currency)}
            {' · '}{t('purch.colAccount')}: <strong>{selected.account || '—'}</strong>
          </p>
          {accounts.length === 0 ? (
            <Notice tone="warn">{t('purch.noAccounts')}</Notice>
          ) : (
            <FormRow>
              <Field label={t('purch.moveTo')}>
                <Select value={moveTo} onChange={(e) => setMoveTo(e.target.value)} disabled={saving}>
                  {!accounts.some((a) => a.name === selected.account) && <option value={selected.account}>{selected.account || '—'}</option>}
                  {(['Expense', 'Investment'] as const).map((type) => {
                    const list = accounts.filter((a) => a.type.toLowerCase() === type.toLowerCase())
                    return list.length ? (
                      <optgroup key={type} label={t(type === 'Expense' ? 'purch.acctExpense' : 'purch.acctInvestment')}>
                        {list.map((a) => <option key={a.name} value={a.name}>{a.name}</option>)}
                      </optgroup>
                    ) : null
                  })}
                </Select>
              </Field>
            </FormRow>
          )}
          <div className="actions">
            <Button onClick={saveAccount} disabled={saving || !moveTo || moveTo === selected.account}>
              {saving ? t('common.loading') : t('common.save')}
            </Button>
            <Button variant="ghost" onClick={() => setSelected(null)} disabled={saving}>{t('common.cancel')}</Button>
          </div>
        </section>
      )}
      {loading && <p className="muted">{t('common.loading')}</p>}
      {displayed && (
        <div ref={historyRef}>
          <Stats items={[
            { label: t('purch.historyLines'), value: fmtNum(displayed.count) },
            { label: t('checkout.total'), value: fmtTotals(displayed.totals) },
          ]} />
          <p className="muted">{t('purch.filterHint')} {t('purch.clickToChange')}</p>
          {!displayed.count && (
            <DataTable columns={columns} rows={[]} rowKey={(row) => String(row.rowIndex)}
              columnFilters={columnFilters} empty={t('purch.noMatchingHistory')} />
          )}
          {displayed.groups.map((group) => (
            <section key={`${groupBy}:${group.key}`} className="purch-history__group">
              {groupBy !== 'none' && (
                <h3>
                  {groupBy === 'product'
                    ? [group.product || t('purch.unknownProduct'), group.unit].filter(Boolean).join(' / ')
                    : group.weekStart
                      ? `${fmtDateOnly(group.weekStart)} - ${fmtDateOnly(addDays(group.weekStart, 6))}`
                      : t('purch.unknownWeek')}
                  {' - '}{fmtTotals(group.totals)}
                </h3>
              )}
              <DataTable
                columns={columns}
                rows={group.rows}
                rowKey={(row) => String(row.rowIndex)}
                defaultSort={{ key: 'date', dir: 'desc' }}
                columnFilters={columnFilters}
                empty={t('purch.noHistory')}
                onRowClick={openRow}
                activeRowKey={selected ? String(selected.rowIndex) : undefined}
              />
            </section>
          ))}
        </div>
      )}
    </Panel>
  )
}
