import { useEffect, useState } from 'react'
import type { AuthContext } from '@/services/api'
import { fetchExtraCurrencies } from './api'

/** Codes of the currencies this outlet accepts besides its main one; [] for a one-currency outlet. */
export function useExtraCurrencies(auth: AuthContext): string[] {
  const [codes, setCodes] = useState<string[]>([])
  useEffect(() => {
    let stale = false
    fetchExtraCurrencies(auth).then((x) => {
      if (!stale) setCodes(x.codes)
    })
    return () => {
      stale = true
    }
  }, [auth])
  return codes
}
