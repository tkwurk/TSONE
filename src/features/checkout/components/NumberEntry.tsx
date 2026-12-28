import { useState } from 'react'
import { currencyOf, roundMoney } from '@/lib/currency'

/** "0,35" and "0.35" → 0.35 (up to 3 decimals); null while empty or incomplete. */
function parseDecimal(text: string): number | null {
  const n = parseFloat(text.replace(',', '.'))
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : null
}

/**
 * Without decimals (rupiah), separators are ignored: "25.000" and "25,000" → 25000.
 * With decimals (dollars), the one separator allowed is the decimal point: "4,5" → 4.5.
 */
function parseMoney(text: string, decimals: number): number | null {
  if (decimals) return parseDecimal(text)
  const digits = text.replace(/\D/g, '')
  return digits ? Number(digits) : null
}

/**
 * Typed quantity / price for a variable-quantity line. Valid values apply as the
 * user types, so totals stay current. Emptying the field restores the value it
 * had on focus. A quantity of 0 (which removes the line) only applies on leaving
 * the field, because "0" is also the start of "0.5".
 */
export function NumberEntry({
  kind,
  currency,
  value,
  onChange,
  label,
}: {
  kind: 'qty' | 'price'
  /** Currency of a price; left out = the main currency. */
  currency?: string
  value: number
  onChange: (value: number) => void
  label: string
}) {
  // Text being typed; null when not editing, so +/− changes show through.
  const [draft, setDraft] = useState<string | null>(null)
  const [initial, setInitial] = useState(value)
  const decimals = kind === 'qty' ? 3 : currencyOf(currency).decimals
  const parse = (text: string) => (kind === 'qty' ? parseDecimal(text) : parseMoney(text, decimals))
  const shown = String(kind === 'price' ? roundMoney(value, currency) : value)
  const allowed = decimals ? new RegExp(`^\\d*[.,]?\\d{0,${decimals}}$`) : /^[\d.,\s]*$/

  const edit = (text: string) => {
    if (!allowed.test(text)) return
    setDraft(text)
    const next = parse(text)
    if (next === null) onChange(initial)
    else if (next > 0 || kind === 'price') onChange(next)
  }

  const finish = () => {
    if (kind === 'qty' && draft !== null && parse(draft) === 0) onChange(0)
    setDraft(null)
  }

  return (
    <input
      className={`num-entry num-entry--${kind}`}
      type="text"
      inputMode={decimals ? 'decimal' : 'numeric'}
      autoComplete="off"
      aria-label={label}
      value={draft ?? shown}
      onFocus={(e) => {
        setInitial(value)
        e.currentTarget.select()
      }}
      onChange={(e) => edit(e.target.value)}
      onBlur={finish}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
    />
  )
}
