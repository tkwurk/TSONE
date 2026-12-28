import { useCallback, useLayoutEffect, useState } from 'react'
import { api, getSelectedOutlet, type AuthContext } from '@/services/api'
import { DEFAULT_CURRENCY, setCurrency, type Currency } from '@/lib/currency'
import { DEFAULT_TZ, setBusinessTimeZone } from '@/lib/dates'

const CACHE_KEY = 'ts4.outletSettings'

interface OutletSettings {
  currency: Currency
  timeZone: string
}

const isCurrency = (c: unknown): c is Currency =>
  !!c && typeof (c as Currency).code === 'string' && Number.isInteger((c as Currency).decimals)
const isSettings = (s: unknown): s is OutletSettings =>
  !!s && isCurrency((s as OutletSettings).currency) && !!(s as OutletSettings).timeZone

function readCache(): Record<string, OutletSettings> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}')
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, OutletSettings>) : {}
  } catch {
    return {}
  }
}

/**
 * Loads the signed-in outlet's main currency and time zone before any amount or
 * date is shown. They never change once set, so they are fetched once per outlet
 * and device. If they cannot be loaded the app waits for a retry: a guessed
 * currency or business day is worse.
 */
export function useOutletSettings(auth: Pick<AuthContext, 'username' | 'deviceId' | 'outlet'> | null) {
  // Keyed by backend URL: a recreated outlet may reuse a name.
  const url = auth ? (getSelectedOutlet()?.url ?? '') : ''
  const [readyFor, setReadyFor] = useState('')
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const { username, deviceId, outlet } = auth ?? {}

  useLayoutEffect(() => {
    if (!url || !username) return
    const use = (s: OutletSettings) => {
      setCurrency(s.currency)
      setBusinessTimeZone(s.timeZone)
      setReadyFor(url)
    }
    const cached = readCache()[url]
    if (isSettings(cached)) {
      use(cached)
      return
    }
    let stale = false
    setFailed(false)
    api
      .outletSettings<{ currency?: Currency; timeZone?: string; final?: boolean }>({ username, deviceId, outlet })
      .then((r) => {
        if (stale) return
        if (r.success && isCurrency(r.data?.currency)) {
          const { code, decimals } = r.data.currency
          const settings = { currency: { code, decimals }, timeZone: r.data.timeZone || DEFAULT_TZ }
          // Only settings that are really defined are final; fallbacks are asked for again.
          if (r.data.final) localStorage.setItem(CACHE_KEY, JSON.stringify({ ...readCache(), [url]: settings }))
          use(settings)
        } else if (r.code === 'UNKNOWN_EVENT') {
          use({ currency: DEFAULT_CURRENCY, timeZone: DEFAULT_TZ }) // Backend from before these settings. Not cached.
        } else {
          setFailed(true)
        }
      })
    return () => {
      stale = true
    }
  }, [url, username, deviceId, outlet, attempt])

  const retry = useCallback(() => setAttempt((n) => n + 1), [])
  return { ready: !!url && readyFor === url, failed, retry }
}
