import { useState } from 'react'
import type { AuthContext } from '@/services/api'
import { Button, Field, FormRow, Notice, Panel, Select } from '@/components/ui'
import { useI18n } from '@/i18n'
import { CURRENCY_CODES, useCurrency } from '@/lib/currency'
import { saveExtraCurrencies } from '../api'

/** Admin ▸ Currencies: which currencies, besides the fixed main one, products can be priced in. */
export function CurrenciesAdmin({
  auth,
  codes,
  onSaved,
}: {
  auth: AuthContext
  codes: string[]
  onSaved: (codes: string[]) => void
}) {
  const { t } = useI18n()
  const main = useCurrency().code
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ tone: 'info' | 'error'; text: string } | null>(null)

  const save = async (next: string[]) => {
    setSaving(true)
    setMsg(null)
    const r = await saveExtraCurrencies(next, auth)
    setSaving(false)
    if (r.success) {
      onSaved(r.data?.extraCurrencies ?? next)
      setMsg({ tone: 'info', text: t('common.saved') })
    } else setMsg({ tone: 'error', text: r.error ?? '' })
  }

  return (
    <Panel title={`💱 ${t('cur.title')}`}>
      <p className="muted">{t('cur.help')}</p>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <p>
        {t('cur.main')}: <strong>{main}</strong>
      </p>
      <div className="actions">
        {codes.length === 0 && <span className="muted">{t('cur.none')}</span>}
        {codes.map((c) => (
          <Button
            key={c}
            variant="ghost"
            disabled={saving}
            aria-label={`${t('cur.remove')} ${c}`}
            title={`${t('cur.remove')} ${c}`}
            onClick={() => save(codes.filter((x) => x !== c))}
          >
            {c} ✕
          </Button>
        ))}
      </div>
      <FormRow>
        <Field label={t('cur.add')}>
          <Select value="" disabled={saving} onChange={(e) => e.target.value && save([...codes, e.target.value])}>
            <option value="">—</option>
            {CURRENCY_CODES.filter((c) => c !== main && !codes.includes(c)).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        </Field>
      </FormRow>
    </Panel>
  )
}
