export type CopySource = string | (() => Promise<string>)

/**
 * The list carries only a preview, so a copy reads the whole result first. A failed read rejects; the preview is never
 * copied in its place.
 */
export function resultCopySource({
  fullResultText,
  hasRecordResult,
  fallbackText,
  loadFullResult,
}: {
  /** Null until the record has loaded. */
  readonly fullResultText: string | null | undefined
  /** The list then carries a preview of it. */
  readonly hasRecordResult: boolean
  /** For a tool call with no Delegation record. */
  readonly fallbackText: string | null
  readonly loadFullResult: (() => Promise<string>) | undefined
}): CopySource | null {
  if (fullResultText != null) return fullResultText
  if (!hasRecordResult) return fallbackText
  return loadFullResult ?? (() => Promise.reject(new Error('The full result is not available.')))
}

/** Fails with a readable message. */
export async function readFullResult(read: () => Promise<{ readonly resultText: string | null }>): Promise<string> {
  let record: { readonly resultText: string | null }
  try {
    record = await read()
  } catch (cause) {
    throw new Error(cause instanceof Error && cause.message ? cause.message : 'The full result could not be loaded.')
  }
  if (record.resultText === null) throw new Error('The delegated task has no result to copy.')
  return record.resultText
}
