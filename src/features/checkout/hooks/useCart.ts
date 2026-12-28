import { useCallback, useMemo, useState } from 'react'
import { cleanSum } from '@/lib/currency'
import { sellableItems, totalsOf, type CartItem } from '../types'

const LEFTOVER_SUFFIX = '::leftover'

/** Quantities keep up to 3 decimals (e.g. grams of a kg), without float noise. */
const roundQty = (qty: number) => Math.max(0, Math.round(qty * 1000) / 1000)

/** Isolated cart state + operations (kept out of the view component). */
export function useCart() {
  const [items, setItems] = useState<CartItem[]>([])

  const add = useCallback((item: Omit<CartItem, 'qty'>) => {
    setItems((prev) => {
      const i = prev.findIndex((p) => p.key === item.key)
      if (i >= 0) {
        const next = [...prev]
        next[i] = { ...next[i], qty: next[i].qty + 1 }
        return next
      }
      return [...prev, { ...item, qty: 1 }]
    })
  }, [])

  const setQty = useCallback((key: string, qty: number) => {
    setItems((prev) => prev.map((p) => (p.key === key ? { ...p, qty } : p)).filter((p) => p.qty > 0))
  }, [])

  const remove = useCallback((key: string) => {
    setItems((prev) => prev.filter((p) => p.key !== key))
  }, [])

  const clear = useCallback(() => setItems([]), [])

  /** Drop the lines of an order that was just paid; other currencies stay for the next payment. */
  const removeLines = useCallback((keys: string[]) => {
    setItems((prev) => prev.filter((p) => !keys.includes(p.key)))
  }, [])

  /** Replace the whole cart (used when retrieving a parked order). */
  const load = useCallback((next: CartItem[]) => setItems(next.map((i) => ({ ...i }))), [])

  /** Mirrors toggleSoldOutFlag(): sold-out lines are excluded from the total and saved as missed. */
  const toggleSoldOut = useCallback((key: string) => {
    setItems((prev) => prev.map((p) => (p.key === key ? { ...p, isSoldOut: !p.isSoldOut } : p)))
  }, [])

  /**
   * Mirrors toggleLeftoverFlag(): a product is either in the cart as a normal
   * line OR as a single zero-priced leftover line (never both).
   */
  const toggleLeftover = useCallback((base: Omit<CartItem, 'qty'>) => {
    const leftoverKey = base.key + LEFTOVER_SUFFIX
    setItems((prev) => {
      if (prev.some((p) => p.key === leftoverKey)) return prev.filter((p) => p.key !== leftoverKey)
      const withoutRegular = prev.filter((p) => p.key !== base.key)
      return [
        ...withoutRegular,
        { ...base, key: leftoverKey, price: 0, qty: 1, isLeftover: true, originalPrice: base.price },
      ]
    })
  }, [])

  const isLeftover = useCallback((key: string) => items.some((p) => p.key === key + LEFTOVER_SUFFIX), [items])

  /** Mirrors addCustomItemToCart(): free-text item in MISC. */
  const addCustom = useCallback((name: string, price: number) => {
    const key = 'custom::' + name.trim().toLowerCase() + '::' + price
    setItems((prev) => {
      const i = prev.findIndex((p) => p.key === key)
      if (i >= 0) {
        const next = [...prev]
        next[i] = { ...next[i], qty: next[i].qty + 1 }
        return next
      }
      return [...prev, { key, name: name.trim(), price, qty: 1, category: 'MISC', isCustom: true }]
    })
  }, [])

  /** Mirrors adjustVariableQuantity(): fractional qty in steps (e.g. 0.1), floored at 0. */
  const adjustVariableQty = useCallback((base: Omit<CartItem, 'qty'>, delta: number) => {
    setItems((prev) => {
      const i = prev.findIndex((p) => p.key === base.key)
      if (i >= 0) {
        const qty = roundQty(prev[i].qty + delta)
        if (qty === 0) return prev.filter((_, idx) => idx !== i)
        const next = [...prev]
        next[i] = { ...next[i], qty }
        return next
      }
      const qty = roundQty(delta)
      if (qty === 0) return prev
      return [...prev, { ...base, qty, isVariableQuantity: true }]
    })
  }, [])

  /** Mirrors adjustVariablePrice(): price in steps (priceStep(), e.g. ±1000), floored at 0. */
  const adjustVariablePrice = useCallback((base: Omit<CartItem, 'qty'>, delta: number) => {
    setItems((prev) => {
      const i = prev.findIndex((p) => p.key === base.key)
      if (i >= 0) {
        const next = [...prev]
        next[i] = { ...next[i], price: Math.max(0, cleanSum(next[i].price + delta, next[i].currency)) }
        return next
      }
      // No line yet: start one at the smallest step so the adjusted price is kept.
      return [...prev, { ...base, price: Math.max(0, cleanSum(base.price + delta, base.currency)), qty: 0.1, isVariableQuantity: true }]
    })
  }, [])

  /** Typed quantity for a variable-quantity product; 0 removes the line. */
  const setVariableQty = useCallback((base: Omit<CartItem, 'qty'>, value: number) => {
    const qty = roundQty(value)
    setItems((prev) => {
      if (qty === 0) return prev.filter((p) => p.key !== base.key)
      if (prev.some((p) => p.key === base.key)) return prev.map((p) => (p.key === base.key ? { ...p, qty } : p))
      return [...prev, { ...base, qty, isVariableQuantity: true }]
    })
  }, [])

  /** Typed price for a variable-quantity product; starts a line of 1 if there is none. */
  const setVariablePrice = useCallback((base: Omit<CartItem, 'qty'>, value: number) => {
    const price = Math.max(0, value)
    setItems((prev) => {
      if (prev.some((p) => p.key === base.key)) return prev.map((p) => (p.key === base.key ? { ...p, price } : p))
      return [...prev, { ...base, price, qty: 1, isVariableQuantity: true }]
    })
  }, [])

  const totals = useMemo(() => totalsOf(sellableItems(items)), [items])
  const count = useMemo(() => roundQty(sellableItems(items).reduce((sum, i) => sum + i.qty, 0)), [items])
  const qtyOf = useCallback((key: string) => items.find((p) => p.key === key)?.qty ?? 0, [items])
  const priceOf = useCallback((key: string) => items.find((p) => p.key === key)?.price, [items])

  return {
    items,
    add,
    setQty,
    remove,
    clear,
    removeLines,
    load,
    toggleSoldOut,
    toggleLeftover,
    isLeftover,
    addCustom,
    adjustVariableQty,
    adjustVariablePrice,
    setVariableQty,
    setVariablePrice,
    totals,
    count,
    qtyOf,
    priceOf,
  }
}
