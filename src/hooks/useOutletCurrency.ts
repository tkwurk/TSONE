import { useCallback, useLayoutEffect, useState } from 'react'
import { api, getSelectedOutlet, type AuthContext } from '@/services/api'
import { DEFAULT_CURRENCY, setCurrency, type Currency } from '@/lib/currency'

const CACHE_KEY = 'ts4.outletCurrency'

const isCurrency = (c: unknown): c is Currency =>
  !!c && typeof (c as Currency).code === 'string' && Number.isInteger((c as Currency).decimals)

function readCache(): Record<string, Currency> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}')
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, Currency>) : {}
  } catch {
    return {}
  }
}

/**
 * Loads the signed-in outlet's main currency before any amount is shown. It never
 * changes, so it is fetched once per outlet and device. If it cannot be loaded
 * the app waits for a retry: showing amounts in a guessed currency is worse.
 */
export function useOutletCurrency(auth: Pick<AuthContext, 'username' | 'deviceId' | 'outlet'> | null) {
  // Keyed by backend URL: a recreated outlet may reuse a name.
  const url = auth ? (getSelectedOutlet()?.url ?? '') : ''
  const [readyFor, setReadyFor] = useState('')
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const { username, deviceId, outlet } = auth ?? {}

  useLayoutEffect(() => {
    if (!url || !username) return
    const use = (c: Currency) => {
      setCurrency(c)
      setReadyFor(url)
    }
    const cached = readCache()[url]
    if (isCurrency(cached)) {
      use(cached)
      return
    }
    let stale = false
    setFailed(false)
    api.outletSettings<{ currency?: unknown }>({ username, deviceId, outlet }).then((r) => {
      if (stale) return
      const currency = r.success ? r.data?.currency : undefined
      if (isCurrency(currency)) {
        const { code, decimals } = currency
        // Only a currency that is really set is final; the rupiah fallback is asked for again.
        if ((currency as { defined?: boolean }).defined) {
          localStorage.setItem(CACHE_KEY, JSON.stringify({ ...readCache(), [url]: { code, decimals } }))
        }
        use({ code, decimals })
      } else if (r.code === 'UNKNOWN_EVENT') {
        use(DEFAULT_CURRENCY) // Backend from before this setting: rupiah. Not cached.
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
