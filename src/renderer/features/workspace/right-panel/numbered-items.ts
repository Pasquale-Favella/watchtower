/** A value from a list whose order is fixed by its source (table columns, row cells, notebook cells). */
export interface Numbered<T> {
  /** 1-based position, which is the value's identity: the list is replaced as a whole, never reordered. */
  readonly number: number
  readonly value: T
}

/** Pairs each value with its 1-based position, counted from `first`. */
export function numbered<T>(values: readonly T[], first = 1): readonly Numbered<T>[] {
  return values.map((value, index) => ({ number: first + index, value }))
}
