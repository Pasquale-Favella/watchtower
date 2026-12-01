/** A list item paired with a render key that is stable across reorders, inserts and deletes. */
export interface KeyedItem<T> {
  readonly key: string
  readonly item: T
  /** Position in the input list, for display only: never use it as the key. */
  readonly index: number
}

/**
 * Keys for list items that carry no unique id: the caller's natural identity (`keyOf`),
 * disambiguated by how many earlier items share it, so the key never depends on the position
 * of unrelated items.
 */
export function withOccurrenceKeys<T>(items: readonly T[], keyOf: (item: T) => string): KeyedItem<T>[] {
  const seen = new Map<string, number>()
  return items.map((item, index) => {
    const base = keyOf(item)
    const occurrence = seen.get(base) ?? 0
    seen.set(base, occurrence + 1)
    return { key: `${base}#${occurrence}`, item, index }
  })
}

/** Keys for `count` interchangeable placeholder slots (skeleton rows), stable per slot. */
export function slotKeys(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, slot) => `${prefix}-${slot}`)
}
