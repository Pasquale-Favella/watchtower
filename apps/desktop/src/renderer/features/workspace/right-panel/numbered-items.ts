export interface Numbered<T> {
  /** 1-based position. It is the value's identity: the list is replaced as a whole, never reordered. */
  readonly number: number
  readonly value: T
}

export function numbered<T>(values: readonly T[], first = 1): readonly Numbered<T>[] {
  return values.map((value, index) => ({ number: first + index, value }))
}
