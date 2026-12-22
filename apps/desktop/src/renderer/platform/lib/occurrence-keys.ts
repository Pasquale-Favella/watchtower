export interface KeyedItem<T> {
  readonly key: string
  readonly item: T
  /** For display only: never use it as the key. */
  readonly index: number
}

/**
 * For items without a unique id: `keyOf` plus how many earlier items share it, so the key never depends on unrelated
 * items.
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

/** For interchangeable placeholders such as skeleton rows. */
export function slotKeys(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, slot) => `${prefix}-${slot}`)
}
