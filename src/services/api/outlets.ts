/**
 * Outlet backends. Each outlet has its own Google Sheet + Apps Script Web App;
 * the client only knows each outlet's /exec URL. The user picks an outlet on the
 * login screen and every API call then goes to that outlet's backend.
 *
 * Two sources, merged (registry wins on a name clash):
 * 1. Built in at build time from VITE_OUTLETS, a JSON array:
 *      [{"name":"TS1","url":"https://script.google.com/macros/s/…/exec"}, …]
 *    - GitHub Pages: repository secret VITE_OUTLETS (see .github/workflows/deploy.yml).
 *    - Local dev: read automatically from outlets.local.json (vite.config.ts).
 *    Falls back to a single outlet from VITE_APPS_SCRIPT_URL.
 * 2. The outlet registry, read at runtime from the registry outlet
 *    (VITE_REGISTRY_OUTLET, default: the first built-in outlet). Admins add new
 *    outlets there (Admin ▸ New outlet ▸ Register), so they appear without a
 *    rebuild. The last list fetched is cached for offline starts.
 */
import { useSyncExternalStore } from 'react'

export interface OutletBackend {
  name: string
  url: string
}

const SELECTED_KEY = 'ts4.backendOutlet'
const REGISTRY_CACHE_KEY = 'ts4.outletRegistry'

const isOutlet = (o: unknown): o is OutletBackend =>
  !!o && typeof (o as OutletBackend).name === 'string' && typeof (o as OutletBackend).url === 'string' && !!(o as OutletBackend).url

function parseOutlets(): OutletBackend[] {
  const raw = (import.meta.env.VITE_OUTLETS as string | undefined)?.trim()
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw)
      const entries: unknown[] = Array.isArray(parsed)
        ? parsed
        : Object.entries(parsed as Record<string, unknown>).map(([name, url]) => ({ name, url }))
      const list = entries.filter(isOutlet)
      if (list.length) return list
    } catch {
      console.error('VITE_OUTLETS is not valid JSON; falling back to VITE_APPS_SCRIPT_URL.')
    }
  }
  const single = import.meta.env.VITE_APPS_SCRIPT_URL as string | undefined
  return single ? [{ name: 'Default', url: single }] : []
}

const builtIn: OutletBackend[] = parseOutlets()

/** The outlet that holds the outlet registry. */
export const registryOutlet: OutletBackend | null = (() => {
  const name = (import.meta.env.VITE_REGISTRY_OUTLET as string | undefined)?.trim()
  return (name && builtIn.find((o) => o.name === name)) || builtIn[0] || null
})()

function readCache(): OutletBackend[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(REGISTRY_CACHE_KEY) || '[]')
    return Array.isArray(parsed) ? parsed.filter(isOutlet) : []
  } catch {
    return []
  }
}

function merge(registry: OutletBackend[]): OutletBackend[] {
  const byName = new Map(builtIn.map((o) => [o.name, o]))
  for (const o of registry) byName.set(o.name, { name: o.name, url: o.url })
  return [...byName.values()]
}

/** All outlets known so far. Updated in place when the registry loads. */
export const outlets: OutletBackend[] = merge(readCache())

const listeners = new Set<() => void>()
let snapshot = outlets.slice()

function setRegistry(list: OutletBackend[]): void {
  const registry = list.map(({ name, url }) => ({ name, url }))
  localStorage.setItem(REGISTRY_CACHE_KEY, JSON.stringify(registry))
  outlets.splice(0, outlets.length, ...merge(registry))
  snapshot = outlets.slice()
  listeners.forEach((l) => l())
}

let pending: Promise<void> | null = null

/**
 * Fetch the outlet registry from the registry outlet (once per page load unless
 * `force`). Failures keep the built-in + cached list.
 */
export function refreshOutlets(force = false): Promise<void> {
  if (!registryOutlet) return Promise.resolve()
  if (pending && !force) return pending
  const url = registryOutlet.url
  pending = (async () => {
    // Plain fetch (not callApi): client.ts depends on config.ts, which depends on this file.
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ eventType: 'outlet.registry.requested', payload: {} }),
      redirect: 'follow',
      signal: AbortSignal.timeout(20000),
    })
    const r = (await res.json()) as {
      success?: boolean
      data?: { steps?: Record<string, { success?: boolean; data?: { outlets?: unknown[] } }> }
    }
    const step = r.success ? r.data?.steps?.outletRegistry : undefined
    if (step?.success && Array.isArray(step.data?.outlets)) setRegistry(step.data.outlets.filter(isOutlet))
  })().catch(() => {})
  return pending
}

/** React hook: the outlet list, re-rendering when the registry loads. */
export function useOutlets(): OutletBackend[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => snapshot,
  )
}

/** The outlet this device is using, or null if none chosen yet (and more than one exists). */
export function getSelectedOutlet(): OutletBackend | null {
  const name = localStorage.getItem(SELECTED_KEY)
  const chosen = outlets.find((o) => o.name === name)
  if (chosen) return chosen
  return outlets.length === 1 ? outlets[0] : null
}

export function selectOutlet(name: string): void {
  localStorage.setItem(SELECTED_KEY, name)
}
