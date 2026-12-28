/**
 * The selected outlet's main currency. The server owns it (OutletSettings, set
 * once when the outlet is created, never changed); this module only holds it for
 * display and for rounding typed amounts. Outlets from before the setting use
 * rupiah.
 */
import { useSyncExternalStore } from 'react'

export interface Currency {
  code: string
  /** Decimals used for amounts: 0 for rupiah, 2 for cents. */
  decimals: number
}

export const DEFAULT_CURRENCY: Currency = { code: 'IDR', decimals: 0 }

/** Offered in the new-outlet wizard. Keep in step with CURRENCY_DECIMALS (currency.gs), which validates. */
export const CURRENCY_CODES = [
  'IDR', 'USD', 'SGD', 'MYR', 'THB', 'PHP', 'VND', 'AUD', 'EUR', 'GBP',
  'JPY', 'KRW', 'CNY', 'HKD', 'TWD', 'INR', 'PKR', 'SAR', 'AED',
]

let current = DEFAULT_CURRENCY
const listeners = new Set<() => void>()

export const getCurrency = (): Currency => current

export function setCurrency(next: Currency): void {
  if (next.code === current.code && next.decimals === current.decimals) return
  current = next
  listeners.forEach((l) => l())
}

export function useCurrency(): Currency {
  return useSyncExternalStore((cb) => {
    listeners.add(cb)
    return () => listeners.delete(cb)
  }, getCurrency)
}

/** Round to the currency's decimals (whole rupiah, cents, …). Mirrors roundMoney_ on the server. */
export function roundMoney(amount: number, decimals = current.decimals): number {
  if (!decimals) return Math.round(amount)
  const f = 10 ** decimals
  return Math.round(Number((amount * f).toPrecision(15))) / f
}

/** price × qty as the server records it (moneyLineTotal_): rounded only when the currency has decimals. */
export function lineTotal(price: number, qty: number): number {
  return current.decimals ? roundMoney(price * qty) : price * qty
}

/** A sum of amounts without float noise (0.1 + 0.2); unchanged for currencies without decimals. */
export function cleanSum(amount: number): number {
  return current.decimals ? roundMoney(amount) : amount
}

/** Size of the +/− price buttons: 1,000 for rupiah-like currencies, 100 for yen, 10 for Pakistani rupees, else 1. */
export function priceStep(): number {
  if (current.decimals) return 1
  return { JPY: 100, PKR: 10 }[current.code] ?? 1000
}

export function moneyFormat(locale: string, { code, decimals }: Currency = current): Intl.NumberFormat {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: code,
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })
}

export function currencySymbol(locale: string, currency: Currency = current): string {
  return moneyFormat(locale, currency).formatToParts(0).find((p) => p.type === 'currency')?.value ?? currency.code
}
