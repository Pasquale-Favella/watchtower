import type { CachedCall, CachedFile, FileFingerprint } from '@watchtower/shared/schemas/session-cache'

export type ReconcileAction =
  { action: 'unchanged' } | { action: 'appended'; readFromOffset: number } | { action: 'modified' } | { action: 'new' }

export function reconcileFile(current: FileFingerprint, cached: CachedFile | undefined): ReconcileAction {
  if (!cached) return { action: 'new' }

  const fp = cached.fingerprint

  if (
    fp.dev === current.dev &&
    fp.ino === current.ino &&
    fp.mtimeMs === current.mtimeMs &&
    fp.sizeBytes === current.sizeBytes
  ) {
    return { action: 'unchanged' }
  }

  if (
    cached.lastCompleteLineOffset !== undefined &&
    // A file truncated and regrown can leave the cached offset past its end; reading from there
    // would drop the appended tail.
    cached.lastCompleteLineOffset <= current.sizeBytes &&
    fp.dev === current.dev &&
    fp.ino === current.ino &&
    current.sizeBytes > fp.sizeBytes
  ) {
    return { action: 'appended', readFromOffset: cached.lastCompleteLineOffset }
  }

  return { action: 'modified' }
}

// Streaming Claude messages repeat a dedup key with updated usage: keep the earliest timestamp,
// take the rest from the latest.

export function mergeCallByDedupKey(existing: CachedCall, incoming: CachedCall): CachedCall {
  return {
    ...incoming,
    timestamp: existing.timestamp < incoming.timestamp ? existing.timestamp : incoming.timestamp,
  }
}
