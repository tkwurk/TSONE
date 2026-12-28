import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { currencyOf, currencySymbol, moneyFormat, useCurrency, type CurrencyTotal } from '@/lib/currency'
import { dict, type Lang } from './dict'

export interface I18n {
  lang: Lang
  setLang: (l: Lang) => void
  /** Translate a key; falls back to English, then the key itself. */
  t: (key: string) => string
  /** Amount for the active locale, e.g. "Rp 8.000"; in the main currency unless a code is given. */
  fmtMoney: (n: number, currency?: string) => string
  /** One amount per currency, e.g. "PKR 500 + $5.00". */
  fmtTotals: (totals: CurrencyTotal[]) => string
  /** Same, without the currency symbol (receipts, dense tables). */
  fmtAmount: (n: number, currency?: string) => string
  /** The currency's symbol for the active locale, e.g. "Rp". */
  moneySymbol: (currency?: string) => string
  /** Number formatted for the active locale. */
  fmtNum: (n: number) => string
}

const LANG_KEY = 'ts4.lang'
const I18nContext = createContext<I18n | null>(null)

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(
    () => (localStorage.getItem(LANG_KEY) as Lang) || 'id',
  )

  const setLang = useCallback((l: Lang) => {
    localStorage.setItem(LANG_KEY, l)
    setLangState(l)
  }, [])

  const currency = useCurrency()
  const value = useMemo<I18n>(() => {
    const locale = lang === 'id' ? 'id-ID' : 'en-US'
    const formats = new Map<string, { money: Intl.NumberFormat; amount: Intl.NumberFormat }>()
    const formatOf = (code = '') => {
      let f = formats.get(code)
      if (!f) {
        const c = code ? currencyOf(code) : currency
        const digits = { minimumFractionDigits: c.decimals, maximumFractionDigits: c.decimals }
        f = { money: moneyFormat(locale, c), amount: new Intl.NumberFormat(locale, digits) }
        formats.set(code, f)
      }
      return f
    }
    const fmtMoney = (n: number, code?: string) => formatOf(code).money.format(Number.isFinite(n) ? n : 0)
    const num = new Intl.NumberFormat(locale)
    return {
      lang,
      setLang,
      t: (key) => dict[lang]?.[key] ?? dict.en[key] ?? key,
      fmtMoney,
      fmtTotals: (totals) => (totals.length ? totals.map((x) => fmtMoney(x.total, x.currency)).join(' + ') : fmtMoney(0)),
      fmtAmount: (n, code) => formatOf(code).amount.format(Number.isFinite(n) ? n : 0),
      moneySymbol: (code) => currencySymbol(locale, code ? currencyOf(code) : currency),
      fmtNum: (n) => num.format(Number.isFinite(n) ? n : 0),
    }
  }, [lang, setLang, currency])

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

/** Like useI18n, but returns null outside the provider (shared UI widgets). */
export function useOptionalI18n(): I18n | null {
  return useContext(I18nContext)
}

export function useI18n(): I18n {
  const ctx = useContext(I18nContext)
  if (!ctx) throw new Error('useI18n must be used within an I18nProvider')
  return ctx
}
