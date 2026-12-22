import * as Predicate from 'effect/Predicate'

/**
 * Dot-separated; `*` matches every key of an object or index of an array, as in
 * `params.update._meta.*`.
 */
export type FramePath = string

export interface PathRule {
  readonly path: FramePath
  /** For outbound rules, receives the recorded frame. */
  readonly when?: ((frame: unknown) => boolean) | undefined
}

export interface BindingRule extends PathRule {
  /**
   * Values bound in one namespace never rewrite those of another, such as the JSON-RPC ids of each
   * side.
   */
  readonly namespace: string
}

/**
 * `capture` binds outbound values the driver generates instead of comparing them; `rewriteInbound`
 * replaces inbound references to them with the live value. `ignore` paths may differ or be absent
 * on either side. `normalize` runs on both outbound frames before comparison.
 */
export interface FrameRules {
  readonly capture?: ReadonlyArray<BindingRule> | undefined
  readonly rewriteInbound?: ReadonlyArray<BindingRule> | undefined
  readonly ignore?: ReadonlyArray<PathRule> | undefined
  readonly normalize?: ((frame: unknown) => unknown) | undefined
}

export interface FrameDifference {
  readonly path: string
  readonly expected: unknown
  readonly actual: unknown
  readonly reason: string
}

type Segment = string | number

export class ReplayBindings {
  readonly #namespaces = new Map<string, Map<unknown, unknown>>()

  /** Rebinding to a different live value is a difference. */
  bind(namespace: string, recorded: unknown, live: unknown): string | undefined {
    const values = this.#namespaces.get(namespace) ?? new Map<unknown, unknown>()
    this.#namespaces.set(namespace, values)
    if (values.has(recorded) && values.get(recorded) !== live) {
      return `${namespace} value ${JSON.stringify(recorded)} is already bound to ${JSON.stringify(values.get(recorded))}`
    }
    values.set(recorded, live)
    return undefined
  }

  resolve(namespace: string, recorded: unknown): unknown {
    const values = this.#namespaces.get(namespace)
    return values?.has(recorded) ? values.get(recorded) : recorded
  }
}

/** Drops `undefined` members and functions, so SDK objects compare like their wire form. */
export const toJson = (value: unknown): unknown => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))

const parsePath = (path: FramePath): ReadonlyArray<string> => path.split('.')

const expand = (value: unknown, pattern: ReadonlyArray<string>, prefix: Segment[] = []): Segment[][] => {
  if (pattern.length === 0) return [prefix]
  const [head, ...rest] = pattern
  if (Array.isArray(value)) {
    const indexes = head === '*' ? value.map((_, index) => index) : [Number(head)]
    return indexes
      .filter(index => Number.isInteger(index) && index >= 0 && index < value.length)
      .flatMap(index => expand(value[index], rest, [...prefix, index]))
  }
  if (!Predicate.isObject(value)) return []
  const record = value as Record<string, unknown>
  const keys = head === '*' ? Object.keys(record) : head !== undefined && head in record ? [head] : []
  return keys.flatMap(key => expand(record[key], rest, [...prefix, key]))
}

const get = (value: unknown, path: ReadonlyArray<Segment>): unknown => {
  let current = value
  for (const segment of path) {
    if (!Predicate.isObject(current)) return undefined
    current = (current as Record<Segment, unknown>)[segment]
  }
  return current
}

const set = (value: unknown, path: ReadonlyArray<Segment>, next: unknown): void => {
  const parent = get(value, path.slice(0, -1))
  const last = path.at(-1)
  if (!Predicate.isObject(parent) || last === undefined) return
  const record = parent as Record<Segment, unknown>
  record[last] = next
}

/**
 * Written at an ignored path on both sides, so a value present on only one side still compares
 * equal.
 */
const IGNORED = '<ignored>'

const applies = (rule: PathRule, frame: unknown): boolean => rule.when === undefined || rule.when(frame)

const formatPath = (path: ReadonlyArray<Segment>): string => (path.length === 0 ? '<frame>' : path.join('.'))

export const rewriteInbound = (frame: unknown, rules: FrameRules, bindings: ReplayBindings): unknown => {
  const copy = toJson(frame)
  for (const rule of rules.rewriteInbound ?? []) {
    if (!applies(rule, copy)) continue
    for (const path of expand(copy, parsePath(rule.path))) {
      set(copy, path, bindings.resolve(rule.namespace, get(copy, path)))
    }
  }
  return copy
}

const firstDifference = (expected: unknown, actual: unknown, path: Segment[]): FrameDifference | undefined => {
  if (Object.is(expected, actual)) return undefined
  if (Array.isArray(expected) && Array.isArray(actual)) {
    if (expected.length !== actual.length) {
      return { path: formatPath(path), expected, actual, reason: `array length ${expected.length} != ${actual.length}` }
    }
    for (const [index, item] of expected.entries()) {
      const difference = firstDifference(item, actual[index], [...path, index])
      if (difference) return difference
    }
    return undefined
  }
  if (
    Predicate.isObject(expected) &&
    Predicate.isObject(actual) &&
    !Array.isArray(expected) &&
    !Array.isArray(actual)
  ) {
    const left = expected as Record<string, unknown>
    const right = actual as Record<string, unknown>
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      if (!(key in right))
        return { path: formatPath([...path, key]), expected: left[key], actual: undefined, reason: 'missing' }
      if (!(key in left))
        return { path: formatPath([...path, key]), expected: undefined, actual: right[key], reason: 'unexpected' }
      const difference = firstDifference(left[key], right[key], [...path, key])
      if (difference) return difference
    }
    return undefined
  }
  return { path: formatPath(path), expected, actual, reason: 'value differs' }
}

/** Returns the first difference. Captured values must exist on both sides. */
export const matchOutbound = (
  recorded: unknown,
  live: unknown,
  rules: FrameRules,
  bindings: ReplayBindings,
): FrameDifference | undefined => {
  const normalize = rules.normalize ?? ((frame: unknown) => frame)
  const expected = toJson(normalize(toJson(recorded)))
  const actual = toJson(normalize(toJson(live)))
  for (const rule of rules.capture ?? []) {
    if (!applies(rule, expected)) continue
    for (const path of expand(expected, parsePath(rule.path))) {
      const liveValue = get(actual, path)
      if (liveValue === undefined) {
        return {
          path: formatPath(path),
          expected: get(expected, path),
          actual: undefined,
          reason: 'captured value missing',
        }
      }
      const conflict = bindings.bind(rule.namespace, get(expected, path), liveValue)
      if (conflict)
        return { path: formatPath(path), expected: get(expected, path), actual: liveValue, reason: conflict }
      set(expected, path, liveValue)
    }
  }
  for (const rule of rules.ignore ?? []) {
    if (!applies(rule, expected)) continue
    const pattern = parsePath(rule.path)
    for (const path of [...expand(expected, pattern), ...expand(actual, pattern)]) {
      set(expected, path, IGNORED)
      set(actual, path, IGNORED)
    }
  }
  return firstDifference(expected, actual, [])
}
