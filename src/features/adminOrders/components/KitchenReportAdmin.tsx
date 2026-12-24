import { useCallback, useEffect, useMemo, useState } from 'react'
import { addDays, fmtDateOnly, fmtTimeOnly, localDate } from '@/lib/dates'
import { callSecure } from '@/services/api'
import type { AuthContext } from '@/services/api'
import { Button, DataTable, Field, FormRow, Notice, Panel, TextInput } from '@/components/ui'
import { useI18n } from '@/i18n'

interface CookingBatchEntry {
  rowIndex: number
  date: string
  startTime: string
  endTime: string
  productCode: string
  productName: string
  qty: number
  chef: string
  notes: string
}

type Msg = { tone: 'info' | 'error'; text: string }

/** Admin panel to adjust cooking batch entries for today and yesterday. */
export function KitchenReportAdmin({ auth }: { auth: AuthContext }) {
  const { t } = useI18n()
  const today = localDate()
  const yesterday = addDays(today, -1)

  const [date, setDate] = useState(today)
  const [entries, setEntries] = useState<CookingBatchEntry[]>([])
  const [edits, setEdits] = useState<Record<number, number>>({})
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<Msg | null>(null)
  const [search, setSearch] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setMsg(null)
    const r = await callSecure<{ entries: CookingBatchEntry[] }>(
      'getKitchenBatchEntriesSecure',
      { date, deviceId: auth.deviceId, username: auth.username },
      auth,
    )
    setLoading(false)
    if (!r.ok) {
      setMsg({ tone: 'error', text: r.error ?? 'Failed to load cooking batch entries' })
      return
    }
    setEntries((r.data?.entries as CookingBatchEntry[]) ?? [])
    setEdits({})
  }, [date, auth])

  useEffect(() => {
    load()
  }, [load])

  const isToday = date === today
  const isYesterday = date === yesterday
  const canEdit = isToday || isYesterday

  const q = search.trim().toLowerCase()
  const visible = useMemo(
    () =>
      entries.filter(
        (e) => !q || e.productName.toLowerCase().includes(q) || e.productCode.toLowerCase().includes(q),
      ),
    [entries, q],
  )

  const hasChanges = Object.keys(edits).length > 0

  const save = async () => {
    if (!hasChanges) return
    const changes = Object.entries(edits).map(([rowIndex, qty]) => ({
      rowIndex: Number(rowIndex),
      qty: Math.max(0, qty),
    }))
    setSaving(true)
    setMsg(null)
    const r = await callSecure<{ updated?: number }>(
      'updateKitchenBatchQtySecure',
      { changes, deviceId: auth.deviceId, username: auth.username },
      auth,
    )
    setSaving(false)
    if (r.ok) {
      setMsg({ tone: 'info', text: `Updated ${r.data?.updated ?? changes.length} batch entries` })
      load()
    } else {
      setMsg({ tone: 'error', text: r.error ?? 'Failed to update entries' })
    }
  }

  const handleQtyChange = (rowIndex: number, value: string) => {
    const num = Number(value) || 0
    const original = entries.find((e) => e.rowIndex === rowIndex)?.qty ?? 0
    if (num === original) {
      setEdits((ed) => {
        const next = { ...ed }
        delete next[rowIndex]
        return next
      })
    } else {
      setEdits((ed) => ({ ...ed, [rowIndex]: num }))
    }
  }

  const handleIncrement = (rowIndex: number, delta: number) => {
    const current = edits[rowIndex] ?? entries.find((e) => e.rowIndex === rowIndex)?.qty ?? 0
    handleQtyChange(rowIndex, String(Math.max(0, current + delta)))
  }

  return (
    <Panel title={`🍳 ${t('adm.kitchenBatches') || 'Cooking Batches'}`}>
      <FormRow>
        <Field label={t('kitchen.date')}>
          <TextInput
            type="date"
            value={date}
            min={yesterday}
            max={today}
            onChange={(e) => setDate(e.target.value)}
            disabled={loading}
          />
        </Field>
        <div className="actions" style={{ alignSelf: 'end', gap: '0.5rem' }}>
          <Button variant="ghost" onClick={() => setDate(yesterday)} disabled={loading}>
            {t('kitchen.yesterday') || 'Yesterday'}
          </Button>
          <Button variant="ghost" onClick={() => setDate(today)} disabled={loading}>
            {t('sales.today')}
          </Button>
          <Button variant="ghost" onClick={load} disabled={loading}>
            {loading ? t('common.loading') : '↻'}
          </Button>
        </div>
      </FormRow>

      {msg && <Notice tone={msg.tone === 'error' ? 'error' : 'info'}>{msg.text}</Notice>}

      {!canEdit && (
        <Notice tone="warn">
          Can only edit cooking batches for today or yesterday. Selected date is {fmtDateOnly(date)}.
        </Notice>
      )}

      <FormRow>
        <Field label={t('checkout.search')}>
          <TextInput
            type="search"
            value={search}
            placeholder="Search product..."
            onChange={(e) => setSearch(e.target.value)}
            disabled={!canEdit || loading}
          />
        </Field>
      </FormRow>

      <DataTable
        exportName="cooking-batches"
        rows={visible as unknown as Record<string, unknown>[]}
        rowKey={(r) => String(r.rowIndex)}
        empty={loading ? t('common.loading') : 'No cooking batches for this date'}
        columns={[
          {
            key: 'startTime',
            label: t('kitchen.start') || 'Start Time',
            sortable: true,
            render: (r) => fmtTimeOnly(String(r.startTime || '')),
          },
          {
            key: 'productName',
            label: t('kitchen.product'),
            sortable: true,
          },
          {
            key: 'chef',
            label: t('kitchen.by') || 'Chef',
            sortable: true,
          },
          {
            key: 'qty',
            label: t('kitchen.qtyCooked') || 'Quantity',
            align: 'right',
            sortable: true,
            render: (r) => {
              const rowIdx = Number(r.rowIndex)
              const value = (edits[rowIdx] ?? Number(r.qty)) || 0
              return (
                <div style={{ display: 'flex', gap: '0.25rem', alignItems: 'center', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    onClick={() => handleIncrement(rowIdx, -1)}
                    disabled={!canEdit || loading}
                    className="admin-qty-btn"
                    title="Decrease"
                  >
                    −
                  </button>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    style={{ width: '5rem', textAlign: 'center' }}
                    value={value}
                    onChange={(e) => handleQtyChange(rowIdx, e.target.value)}
                    disabled={!canEdit || loading}
                  />
                  <button
                    type="button"
                    onClick={() => handleIncrement(rowIdx, 1)}
                    disabled={!canEdit || loading}
                    className="admin-qty-btn"
                    title="Increase"
                  >
                    +
                  </button>
                </div>
              )
            },
          },
        ]}
      />

      {canEdit && hasChanges && (
        <div className="actions">
          <Button onClick={save} disabled={saving || !hasChanges}>
            {saving ? t('checkout.submitting') : `💾 Save Changes (${Object.keys(edits).length})`}
          </Button>
        </div>
      )}
    </Panel>
  )
}

