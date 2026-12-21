import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import { FileWriterLive } from '@watchtower/infrastructure/filesystem/file-writer-live'
import { NativeRpcGroup } from '@watchtower/shared/rpc/native'
import type { ExportResult } from '@watchtower/shared/schemas/export'
import AdmZip from 'adm-zip'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as RpcTest from 'effect/rpc/RpcTest'
import type { SaveDialogOptions } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { NativeApplicationServices } from '../src/platform/electron/main/application/native-capabilities.js'
import {
  createNativeApplicationCapabilities,
  type NativeApplicationPorts,
} from '../src/platform/electron/main/application/native-capabilities.js'
import { nativeHandlers } from '../src/platform/electron/main/rpc/native-handlers.js'
import { AppUpdates } from '../src/platform/electron/main/updates.js'
import type { LedgerMcpEndpoint } from '../src/platform/mcp/ledger-endpoint.js'
import { LocalLedgerMcp } from '../src/platform/mcp/local-ledger-mcp.js'
import type { LedgerMcpQueries } from '../src/platform/mcp/query-api.js'
import { fakeDbWorker, type FakeDbWorkerRequest } from './db-worker-fake.js'

type LocalLedgerMcpService = LocalLedgerMcp['Service']

const idleUpdate = {
  revision: 0,
  currentVersion: '1.2.3',
  latestVersion: null,
  updateAvailable: false,
  tag: null,
  phase: 'idle' as const,
  installSupported: true,
  progress: null,
  message: null,
  releaseName: null,
  releaseNotes: null,
  releaseDate: null,
  checkedAt: null,
}

function endpoint(token: string): LedgerMcpEndpoint {
  return { name: 'watchtower-ledger', url: 'http://127.0.0.1:43123/mcp', token }
}

function fakeLocal(overrides: Partial<LocalLedgerMcpService> = {}): LocalLedgerMcpService {
  return LocalLedgerMcp.of({
    connection: () => Effect.succeed(null),
    regenerate: () => Effect.succeed(null),
    status: () => Effect.succeed(null),
    shutdown: () => Effect.void,
    ...overrides,
  })
}

function fakeUpdates() {
  const check = vi.fn()
  return {
    service: AppUpdates.of({
      status: Effect.succeed(idleUpdate),
      check: Effect.sync(() => {
        check()
        return idleUpdate
      }),
      download: Effect.succeed(idleUpdate),
      install: Effect.succeed(idleUpdate),
    }),
    check,
  }
}

const unexpectedWorker: FakeDbWorkerRequest = async tag => {
  throw new Error(`unexpected worker operation: ${tag}`)
}

/** The capability never calls these itself; it only hands them to the local endpoint. */
const ledgerQueries = {} as LedgerMcpQueries

function serviceLayer(local = fakeLocal(), updates = fakeUpdates().service, worker = unexpectedWorker) {
  return Layer.mergeAll(
    NodeFileSystem.layer,
    FileWriterLive.pipe(Layer.provide(NodeFileSystem.layer)),
    Layer.succeed(LocalLedgerMcp, local),
    Layer.succeed(AppUpdates, updates),
    fakeDbWorker(worker),
  )
}

function ports(overrides: Partial<NativeApplicationPorts> = {}): NativeApplicationPorts {
  return {
    workerReady: Effect.void,
    ledgerQueries,
    requestCsvFolder: () => Promise.reject(new Error('unexpected CSV export')),
    version: '1.2.3',
    skillDirectory: '/skills',
    exportDirectory: () => '/exports',
    showSaveDialog: async () => ({ canceled: true }),
    ...overrides,
  }
}

function provide<A, E>(effect: Effect.Effect<A, E, NativeApplicationServices>, layer = serviceLayer()) {
  return Effect.provide(effect, layer)
}

let tempRoot = ''

function makeTempRoot(): string {
  tempRoot = mkdtempSync(join(tmpdir(), 'watchtower-native-capabilities-'))
  return tempRoot
}

afterEach(() => {
  if (tempRoot) rmSync(tempRoot, { recursive: true, force: true })
  tempRoot = ''
})

describe('native application capability owner', () => {
  it('performs worker-backed scan and dismissal through RPC with the typed worker results', async () => {
    const calls: Array<{ tag: string; payload: unknown }> = []
    const request = vi.fn(async (tag: string, payload: unknown): Promise<unknown> => {
      calls.push({ tag, payload })
      if (tag === 'scan:start') return { ok: true }
      if (tag === 'skills:dismiss') return { ok: true }
      throw new Error(`unexpected worker operation: ${tag}`)
    })
    const localCalls: string[] = []
    const update = fakeUpdates()
    const capabilities = createNativeApplicationCapabilities(ports())
    expect(request).not.toHaveBeenCalled()
    expect(localCalls).toEqual([])

    const layer = nativeHandlers(capabilities).pipe(
      Layer.provideMerge(
        serviceLayer(
          fakeLocal({
            connection: () => Effect.sync(() => void localCalls.push('connection')).pipe(Effect.as(null)),
          }),
          update.service,
          request,
        ),
      ),
    )
    const program = Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(NativeRpcGroup)
      const scan = yield* client['scan:start']({ provider: 'claude' })
      const dismissal = yield* client['skills:dismiss']({
        source: 'bash',
        name: 'git status',
        reason: 'too specific',
      })
      return { scan, dismissal }
    }).pipe(Effect.scoped, Effect.provide(layer))

    await expect(Effect.runPromise(program)).resolves.toEqual({
      scan: { ok: true },
      dismissal: { ok: true },
    })
    expect(calls).toEqual([
      { tag: 'scan:start', payload: { provider: 'claude' } },
      { tag: 'skills:dismiss', payload: { source: 'bash', name: 'git status', reason: 'too specific' } },
    ])
    await expect(
      Effect.runPromise(provide(capabilities.getUpdateStatus(), serviceLayer(fakeLocal(), update.service))),
    ).resolves.toEqual(idleUpdate)
    expect(update.check).not.toHaveBeenCalled()
    expect(localCalls).toEqual([])
  })

  it('persists MCP startup mode before start, keeps status read-only, and uses the local endpoint for credentials and rotation', async () => {
    const events: string[] = []
    let startupMode: 'on-demand' | 'at-launch' = 'on-demand'
    let currentServer: LedgerMcpEndpoint | null = null
    const worker: FakeDbWorkerRequest = async (tag, payload) => {
      events.push(`worker:${tag}`)
      if (tag === 'ledger-mcp:startup:get') return startupMode
      if (tag === 'ledger-mcp:startup:set') {
        startupMode = (payload as { mode: typeof startupMode }).mode
        return startupMode
      }
      throw new Error(`unexpected worker operation: ${tag}`)
    }
    const local = fakeLocal({
      connection: () =>
        Effect.sync(() => {
          events.push('local:connection')
          return currentServer
        }),
      regenerate: () =>
        Effect.sync(() => {
          events.push('local:regenerate')
          currentServer = endpoint('rotated-token')
          return currentServer
        }),
      status: () =>
        Effect.sync(() => {
          events.push('local:status')
          return currentServer
        }),
    })
    const capabilities = createNativeApplicationCapabilities(ports())
    const services = serviceLayer(local, fakeUpdates().service, worker)
    expect(events).toEqual([])

    await expect(Effect.runPromise(provide(capabilities.getLedgerMcpStatus(), services))).resolves.toEqual({
      startupMode: 'on-demand',
      running: false,
      url: null,
    })
    expect(events).toEqual(['worker:ledger-mcp:startup:get', 'local:status'])
    expect(events).not.toContain('local:connection')

    events.length = 0
    await expect(
      Effect.runPromise(provide(capabilities.setLedgerMcpStartupMode('at-launch'), services)),
    ).resolves.toEqual({ startupMode: 'at-launch', running: false, url: null })
    expect(events).toEqual([
      'worker:ledger-mcp:startup:set',
      'local:connection',
      'worker:ledger-mcp:startup:get',
      'local:status',
    ])

    currentServer = endpoint('initial-token')
    events.length = 0
    const credential = await Effect.runPromise(provide(capabilities.getLedgerMcpConnection(), serviceLayer(local)))
    expect(credential).toEqual({
      url: 'http://127.0.0.1:43123/mcp',
      config: JSON.stringify(
        {
          mcpServers: {
            'watchtower-ledger': {
              type: 'http',
              url: 'http://127.0.0.1:43123/mcp',
              headers: { Authorization: 'Bearer initial-token' },
            },
          },
        },
        null,
        2,
      ),
    })
    expect(events).toEqual(['local:connection'])

    events.length = 0
    await expect(Effect.runPromise(provide(capabilities.regenerateLedgerMcpToken(), services))).resolves.toEqual({
      startupMode: 'at-launch',
      running: true,
      url: 'http://127.0.0.1:43123/mcp',
    })
    expect(events).toEqual(['local:regenerate', 'worker:ledger-mcp:startup:get', 'local:status'])
    events.length = 0
    const rotated = await Effect.runPromise(provide(capabilities.getLedgerMcpConnection(), serviceLayer(local)))
    expect(rotated.config).toContain('Bearer rotated-token')
    expect(events).toEqual(['local:connection'])
  })

  it('waits for worker readiness before returning the local credential', async () => {
    let releaseReady!: () => void
    const ready = new Promise<void>(resolve => {
      releaseReady = resolve
    })
    let connections = 0
    const local = fakeLocal({
      connection: () =>
        Effect.sync(() => {
          connections++
          return endpoint('ready-token')
        }),
    })
    const capabilities = createNativeApplicationCapabilities(ports({ workerReady: Effect.promise(() => ready) }))

    const pending = Effect.runPromise(provide(capabilities.getLedgerMcpConnection(), serviceLayer(local)))
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(connections).toBe(0)
    releaseReady()
    await expect(pending).resolves.toMatchObject({ url: 'http://127.0.0.1:43123/mcp' })
    expect(connections).toBe(1)
  })

  it('keeps approved export destinations, treats dialog cancellation as no export, and uses the CSV zip flow', async () => {
    const root = makeTempRoot()
    const chosenJson = join(root, 'protected', 'chosen.json')
    const chosenCsv = join(root, 'chosen-export')
    const workerCalls: Array<{ tag: string; payload: unknown }> = []
    const worker = async (tag: string, payload: unknown): Promise<ExportResult> => {
      workerCalls.push({ tag, payload })
      if (tag === 'export:json') return { ok: true, path: chosenJson }
      if (tag === 'export:csv') {
        const staging = (payload as { outputPath: string }).outputPath
        mkdirSync(staging)
        writeFileSync(join(staging, 'sessions.csv'), 'id,cost\ns-1,1.25')
        return { ok: true, path: staging }
      }
      throw new Error(`unexpected worker operation: ${tag}`)
    }
    let chooseCsv = false
    const showSaveDialog = vi.fn(async () =>
      chooseCsv ? { canceled: false, filePath: chosenCsv } : { canceled: true },
    )
    const capabilities = createNativeApplicationCapabilities(
      ports({
        requestCsvFolder: outputPath => worker('export:csv', { outputPath }),
        skillDirectory: join(root, 'skills'),
        exportDirectory: () => root,
        showSaveDialog,
      }),
    )
    const layer = serviceLayer(fakeLocal(), fakeUpdates().service, worker)

    await expect(
      Effect.runPromise(provide(capabilities.exportData({ format: 'json', destination: chosenJson }), layer)),
    ).resolves.toEqual({ ok: true, path: chosenJson })
    expect(workerCalls).toEqual([{ tag: 'export:json', payload: { outputPath: chosenJson } }])
    expect(showSaveDialog).not.toHaveBeenCalled()

    await expect(Effect.runPromise(provide(capabilities.exportData({ format: 'json' }), layer))).resolves.toEqual({
      ok: false,
      cancelled: true,
    })
    expect(workerCalls).toHaveLength(1)

    chooseCsv = true
    const csvResult = await Effect.runPromise(provide(capabilities.exportData({ format: 'csv' }), layer))
    expect(csvResult).toMatchObject({ ok: true, path: `${chosenCsv}.zip` })
    expect(workerCalls).toHaveLength(2)
    expect(workerCalls[1]?.tag).toBe('export:csv')
    const stagingPath = (workerCalls[1]?.payload as { outputPath?: unknown } | undefined)?.outputPath
    if (typeof stagingPath !== 'string') throw new Error('expected CSV staging path')
    expect(existsSync(stagingPath)).toBe(false)
    expect(existsSync(`${chosenCsv}.zip`)).toBe(true)
    const archive = new AdmZip(`${chosenCsv}.zip`)
    const csvEntry = archive.getEntries().find(entry => entry.entryName.endsWith('/sessions.csv'))
    expect(csvEntry).toBeDefined()
    expect(csvEntry && archive.readAsText(csvEntry)).toBe('id,cost\ns-1,1.25')
  })

  it('writes a skill only to the dialog-approved path and does not create files on cancellation', async () => {
    const root = makeTempRoot()
    const skillDirectory = join(root, 'managed-skills')
    const approvedPath = join(root, 'chosen', 'SKILL.md')
    const shownOptions: SaveDialogOptions[] = []
    const showSaveDialog: NativeApplicationPorts['showSaveDialog'] = async options => {
      shownOptions.push(options)
      return { canceled: false, filePath: approvedPath }
    }
    const capabilities = createNativeApplicationCapabilities(
      ports({ skillDirectory, exportDirectory: () => root, showSaveDialog }),
    )
    const request = { name: 'Git Status!!', content: '# Reusable workflow' }

    await expect(Effect.runPromise(provide(capabilities.saveSkill(request)))).resolves.toEqual({
      ok: true,
      path: approvedPath,
    })
    expect(shownOptions[0]?.defaultPath).toBe(join(skillDirectory, 'git-status', 'SKILL.md'))
    expect(readFileSync(approvedPath, 'utf8')).toBe(request.content)
    expect(existsSync(join(skillDirectory, 'git-status', 'SKILL.md'))).toBe(false)

    const cancelledRoot = join(root, 'cancelled')
    const cancelled = createNativeApplicationCapabilities(
      ports({ skillDirectory: cancelledRoot, exportDirectory: () => root }),
    )
    await expect(Effect.runPromise(provide(cancelled.saveSkill(request)))).resolves.toEqual({
      ok: false,
      error: 'cancelled',
    })
    expect(existsSync(cancelledRoot)).toBe(false)
  })
})
