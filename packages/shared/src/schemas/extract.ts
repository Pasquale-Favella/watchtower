import * as Schema from 'effect/Schema'

export type UnparsedTally = { count: number }

/**
 * Unknown keys are stripped; a declared field of the wrong type skips just this unit, so a provider
 * version bump never breaks the scan (ADR 0003).
 */
export function parseOrSkip<S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  value: unknown,
  tally: UnparsedTally,
  context: string,
): S['Type'] | null {
  const result = Schema.decodeUnknownResult(schema)(value)
  if (result._tag === 'Success') return result.success
  tally.count++
  // Not logged: `context` embeds source paths, and this module must stay renderer-safe. The tally
  // reaches the Operational log.
  void context
  return null
}
