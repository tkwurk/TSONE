import { Field, Select } from '@/components/ui'
import { useI18n } from '@/i18n'
import { currencyOf } from '@/lib/currency'

/** Currency of an amount being entered; '' = the main currency. Not shown on a one-currency outlet. */
export function CurrencyField({
  extras,
  value,
  onChange,
  disabled,
}: {
  extras: string[]
  value: string
  onChange: (currency: string) => void
  disabled?: boolean
}) {
  const { t } = useI18n()
  if (!extras.length) return null
  return (
    <Field label={t('cur.currency')}>
      <Select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        {['', ...extras].map((c) => (
          <option key={c} value={c}>
            {currencyOf(c).code}
          </option>
        ))}
      </Select>
    </Field>
  )
}
