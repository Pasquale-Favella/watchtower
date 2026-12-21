import { join } from 'node:path'

import { saveSkill } from '@watchtower/core/application/commands/save-skill'
import type { FileWriter } from '@watchtower/core/ports/file-writer'
import { slugifyCandidateName } from '@watchtower/shared/lib/skills-draft'
import type { ExportResult } from '@watchtower/shared/schemas/export'
import type { LedgerMcpConnection, LedgerMcpStatus } from '@watchtower/shared/schemas/ledger-mcp'
import type { SkillsSaveResult } from '@watchtower/shared/schemas/skills'
import * as Effect from 'effect/Effect'
import type * as FileSystem from 'effect/FileSystem'
import * as Schema from 'effect/Schema'
import type { SaveDialogOptions } from 'electron'

import { exportCsvZip } from '@/platform/electron/main/application/export-csv-zip.js'
import { exportStamp } from '@/platform/electron/main/export-zip.js'
import type { NativeRpcCapabilities } from '@/platform/electron/main/rpc/native-handlers.js'
import { AppUpdates } from '@/platform/electron/main/updates.js'
import { DbWorker } from '@/platform/electron/workers/db-worker.js'
import { ledgerHttp, type LedgerMcpEndpoint } from '@/platform/mcp/ledger-endpoint.js'
import { LocalLedgerMcp } from '@/platform/mcp/local-ledger-mcp.js'
import type { LedgerMcpQueries } from '@/platform/mcp/query-api.js'

export interface NativeApplicationPorts {
  /** Succeeds once the db-worker owns the ledger; fails while the ledger is damaged or being rebuilt. Run per call. */
  readonly workerReady: Effect.Effect<void, unknown>
  /** The ledger reads served by the local MCP endpoint. */
  readonly ledgerQueries: LedgerMcpQueries
  /** Asks the db-worker to write the CSV export into a staging folder. */
  readonly requestCsvFolder: (stagingPath: string) => Promise<ExportResult>
  readonly version: string
  readonly skillDirectory: string
  readonly exportDirectory: () => string
  readonly showSaveDialog: (
    options: SaveDialogOptions,
  ) => Promise<{ readonly canceled: boolean; readonly filePath?: string }>
}

export type NativeApplicationServices = FileSystem.FileSystem | FileWriter | LocalLedgerMcp | AppUpdates | DbWorker

/** The local ledger MCP endpoint could not be started, so there is no connection to hand out. An expected outcome:
 *  the endpoint logs its own start failure. */
export class LedgerMcpUnavailableError extends Schema.TaggedError<LedgerMcpUnavailableError>()(
  'LedgerMcpUnavailableError',
  {},
) {
  override get message(): string {
    return 'The ledger MCP server is unavailable.'
  }
}
function connectionDetails(endpoint: LedgerMcpEndpoint): LedgerMcpConnection {
  const server = ledgerHttp(endpoint)
  const headers = Object.fromEntries(server.headers.map(header => [header.name, header.value]))
  return {
    url: server.url,
    config: JSON.stringify({ mcpServers: { [server.name]: { type: 'http', url: server.url, headers } } }, null, 2),
  }
}

/** The existing main-owned operations are shared by RPC and the temporary legacy edge. */
export function createNativeApplicationCapabilities(
  ports: NativeApplicationPorts,
): NativeRpcCapabilities<NativeApplicationServices> {
  const ready = ports.workerReady
  const ledgerQueries = ports.ledgerQueries
  const mcpStatus = Effect.fn('nativeApplication.ledgerMcpStatus')(function* (): Effect.fn.Return<
    LedgerMcpStatus,
    unknown,
    LocalLedgerMcp | DbWorker
  > {
    const startupMode = yield* (yield* DbWorker)['ledger-mcp:startup:get']()
    const local = yield* LocalLedgerMcp
    const server = yield* local.status()
    return { startupMode, running: server !== null, url: server?.url ?? null }
  })

  return {
    startScan: options => Effect.flatMap(DbWorker, worker => worker['scan:start'](options)),
    isScanActive: () => Effect.flatMap(DbWorker, worker => worker['scan:active']()),
    getUpdateStatus: () => Effect.flatMap(AppUpdates, updates => updates.status),
    checkForUpdates: () => Effect.flatMap(AppUpdates, updates => updates.check),
    downloadUpdate: () => Effect.flatMap(AppUpdates, updates => updates.download),
    installUpdate: () => Effect.flatMap(AppUpdates, updates => updates.install),
    getAppVersion: () => Effect.succeed(ports.version),
    getLedgerMcpStatus: mcpStatus,
    setLedgerMcpStartupMode: Effect.fn('nativeApplication.setLedgerMcpStartupMode')(function* (mode) {
      const confirmed = yield* (yield* DbWorker)['ledger-mcp:startup:set']({ mode })
      if (confirmed === 'at-launch') {
        const local = yield* LocalLedgerMcp
        yield* local.connection(ledgerQueries)
      }
      return yield* mcpStatus()
    }),
    getLedgerMcpConnection: Effect.fn('nativeApplication.getLedgerMcpConnection')(function* () {
      yield* ready
      const local = yield* LocalLedgerMcp
      const server = yield* local.connection(ledgerQueries)
      if (!server) return yield* new LedgerMcpUnavailableError()
      return connectionDetails(server)
    }),
    regenerateLedgerMcpToken: Effect.fn('nativeApplication.regenerateLedgerMcpToken')(function* () {
      yield* ready
      const local = yield* LocalLedgerMcp
      yield* local.regenerate(ledgerQueries)
      return yield* mcpStatus()
    }),
    dismissSkill: input => Effect.flatMap(DbWorker, worker => worker['skills:dismiss'](input)),
    saveSkill: Effect.fn('nativeApplication.saveSkill')(function* (input): Effect.fn.Return<
      SkillsSaveResult,
      unknown,
      FileWriter
    > {
      const picked = yield* Effect.tryPromise({
        try: () =>
          ports.showSaveDialog({
            title: 'Save skill',
            defaultPath: join(ports.skillDirectory, slugifyCandidateName(input.name), 'SKILL.md'),
            filters: [{ name: 'SKILL.md', extensions: ['md'] }],
          }),
        catch: cause => cause,
      })
      if (picked.canceled || !picked.filePath) return { ok: false, error: 'cancelled' }
      return yield* saveSkill(picked.filePath, input.content).pipe(
        Effect.map(path => ({ ok: true as const, path })),
        Effect.catchTag('SaveSkillError', error => Effect.succeed({ ok: false as const, error: error.message })),
      )
    }),
    exportData: Effect.fn('nativeApplication.exportData')(function* (input) {
      // A damaged or rebuilding ledger refuses the export before a save dialog asks for a file it cannot write.
      yield* ready
      const worker = yield* DbWorker
      if (input.destination) return yield* worker[`export:${input.format}`]({ outputPath: input.destination })
      if (input.format === 'csv') {
        return yield* exportCsvZip(exportStamp(), {
          defaultDirectory: ports.exportDirectory(),
          showSaveDialog: defaultPath =>
            ports.showSaveDialog({
              title: 'Export CSV',
              defaultPath,
              filters: [{ name: 'ZIP', extensions: ['zip'] }],
            }),
          requestCsvFolder: ports.requestCsvFolder,
        })
      }
      const picked = yield* Effect.tryPromise({
        try: () =>
          ports.showSaveDialog({
            title: 'Export JSON',
            defaultPath: 'watchtower-export.json',
            filters: [{ name: 'JSON', extensions: ['json'] }],
          }),
        catch: cause => cause,
      })
      if (picked.canceled || !picked.filePath) return { ok: false, cancelled: true }
      return yield* worker['export:json']({ outputPath: picked.filePath })
    }),
  }
}
