import { useCallback, useEffect, useRef, useState } from 'react'
import type { AuthContext } from '@/services/api'
import { Button, DataTable, Field, FormRow, Notice, TextArea, TextInput } from '@/components/ui'
import { useI18n } from '@/i18n'
import { currencyOf } from '@/lib/currency'
import { fmtDateTime } from '@/lib/dates'
import { CurrencyField } from '@/features/adminOrders/components/CurrencyField'
import { exchangeCash, fetchCashExchanges, newExchangeRequestId, type CashExchange, type CashExchangeRow } from '../api'

/**
 * Deposits ▸ Exchange cash: notes of one currency changed into another. Both
 * amounts are typed as counted; the rate shown is only there to spot a typing
 * mistake and is never saved. The server moves the cash of both currencies.
 */
export function CashExchangePanel({ auth, extras, onSaved }: { auth: AuthContext; extras: string[]; onSaved: () => void }) {
  const { t, fmtMoney, fmtNum } = useI18n()
  const [paidCurrency, setPaidCurrency] = useState(extras[0])
  const [paid, setPaid] = useState('')
  const [receivedCurrency, setReceivedCurrency] = useState('')
  const [received, setReceived] = useState('')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ tone: 'info' | 'error'; text: string } | null>(null)
  const [rows, setRows] = useState<CashExchangeRow[]>([])
  const requestId = useRef(newExchangeRequestId())

  const load = useCallback(async () => {
    const r = await fetchCashExchanges(auth)
    if (r.success && r.data) setRows(r.data.rows)
    else setMsg({ tone: 'error', text: t('exch.loadFailed') })
  }, [auth, t])
  useEffect(() => {
    load()
  }, [load])

  const paidAmount = Number(paid) || 0
  const receivedAmount = Number(received) || 0
  const same = paidCurrency === receivedCurrency
  const ready = paidAmount > 0 && receivedAmount > 0 && !same
  const textOf = (x: CashExchange) => `${fmtMoney(x.paidAmount, x.paidCurrency)} → ${fmtMoney(x.receivedAmount, x.receivedCurrency)}`
  const paidCode = currencyOf(paidCurrency).code
  const receivedCode = currencyOf(receivedCurrency).code
  const rate = !ready ? '' : receivedAmount >= paidAmount
    ? `1 ${paidCode} = ${fmtNum(receivedAmount / paidAmount)} ${receivedCode}`
    : `1 ${receivedCode} = ${fmtNum(paidAmount / receivedAmount)} ${paidCode}`

  const submit = async () => {
    if (same) return setMsg({ tone: 'error', text: t('exch.sameCurrency') })
    if (!ready) return setMsg({ tone: 'error', text: t('exch.needAmounts') })
    setSaving(true)
    setMsg(null)
    const r = await exchangeCash({ paidCurrency, paidAmount, receivedCurrency, receivedAmount, note: note.trim() }, requestId.current, auth)
    setSaving(false)
    if (!r.success || !r.data) return setMsg({ tone: 'error', text: String(r.error ?? '').replace(/^Pipeline failed at step "[^"]+": /, '') })
    requestId.current = newExchangeRequestId()
    setMsg({ tone: 'info', text: `${t('exch.saved')} — ${textOf(r.data)}` })
    setPaid('')
    setReceived('')
    setNote('')
    load()
    onSaved()
  }

  const amountField = (label: string, currency: string, value: string, onChange: (v: string) => void) => (
    <Field label={label}>
      <TextInput type="number" inputMode={currencyOf(currency).decimals ? 'decimal' : 'numeric'} min={0} step="any" value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  )

  return (
    <>
      <p className="muted">{t('exch.hint')}</p>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <FormRow>
        {amountField(t('exch.paid'), paidCurrency, paid, setPaid)}
        <CurrencyField extras={extras} value={paidCurrency} onChange={setPaidCurrency} />
      </FormRow>
      <FormRow>
        {amountField(t('exch.received'), receivedCurrency, received, setReceived)}
        <CurrencyField extras={extras} value={receivedCurrency} onChange={setReceivedCurrency} />
      </FormRow>
      {ready && (
        <Notice tone="info">
          💱 {textOf({ paidCurrency, paidAmount, receivedCurrency, receivedAmount })} ({rate})
        </Notice>
      )}
      <Field label={t('dep.note')}>
        <TextArea rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <div className="actions">
        <Button onClick={submit} disabled={saving}>
          {saving ? t('checkout.submitting') : `💾 ${t('exch.record')}`}
        </Button>
      </div>
      <DataTable
        exportName="cash-exchanges"
        rows={rows as unknown as Record<string, unknown>[]}
        rowKey={(_, i) => String(i)}
        empty={t('exch.none')}
        columns={[
          { key: 'at', label: t('kitchen.when'), render: (r) => fmtDateTime(String(r.at)) },
          { key: 'paidAmount', label: t('exch.paid'), align: 'right', render: (r) => fmtMoney(Number(r.paidAmount), String(r.paidCurrency)) },
          { key: 'receivedAmount', label: t('exch.received'), align: 'right', render: (r) => fmtMoney(Number(r.receivedAmount), String(r.receivedCurrency)) },
          { key: 'note', label: t('dep.note') },
          { key: 'user', label: t('kitchen.by') },
        ]}
      />
    </>
  )
}
