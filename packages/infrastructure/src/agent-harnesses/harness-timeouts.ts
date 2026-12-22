import { harnessSpecs } from './harnesses/index.js'

/** This module must not import `probe.ts`, which depends on it. */

/** A hung agent degrades to the error status instead of hanging the picker. */
export const HARNESS_HANDSHAKE_TIMEOUT_MS = 15_000

export function probeTimeoutFor(kind: string): number {
  return harnessSpecs.find(spec => spec.kind === kind)?.probeTimeoutMs ?? HARNESS_HANDSHAKE_TIMEOUT_MS
}
