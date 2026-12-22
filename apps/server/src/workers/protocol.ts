/**
 * The wire contract is shared/rpc/worker.ts; these are the local bootstrap and supervisor types.
 */

import type { AppPaths } from '@watchtower/infrastructure/config/environment'

/** Passed through `workerData`, so it is available synchronously at startup. */
export interface DbWorkerData {
  dbPath: string
  dataDir: string
  cacheDir: string
  /**
   * Main's `AppConfig.paths`; absent only in tests, which read the environment here. Secrets are
   * not carried: the worker reads them from its own environment.
   */
  appPaths?: AppPaths
}

/** `manual` events go only to the requesting window; background ones go to every window. */
export type DbWorkerEvent =
  | { event: 'scan:progress'; manual: boolean; progress: unknown }
  | { event: 'scan:error'; manual: boolean; message: string }
  | { event: 'store:changed'; metadata: unknown }
  | { event: 'ledger:reset' }
  | { event: 'scan:idle' }
  | { event: 'config:changed' }
  | { event: 'currency:changed'; currency: unknown }
  | {
      /** Short strings and counts only; main drops anything outside the allowlist. */
      event: 'oplog'
      level: 'debug' | 'info' | 'warn' | 'error'
      logEvent: string
      fields: Record<string, string | number>
    }
