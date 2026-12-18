import { RendererConnection } from '@watchtower/shared/rpc/reconnecting-protocol'
import { WorkspaceRpcError, WorkspaceRpcGroup } from '@watchtower/shared/rpc/workspace'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import * as AtomRpc from 'effect/reactivity/AtomRpc'
import * as RpcTest from 'effect/rpc/RpcTest'
import * as Stream from 'effect/Stream'
import { describe, expect, it } from 'vitest'

import { conversationInstanceKey } from '../src/renderer/features/workspace/conversation/conversation-transcript.js'
import { canonicalPayload } from '../src/renderer/features/workspace/conversation/conversation-view.js'
import type { WorkspaceRequest } from '../src/renderer/features/workspace/lib.js'
import { createWorkspaceAtoms } from '../src/renderer/features/workspace/workspace-atoms.js'

type PageRequest = WorkspaceRequest<'workspace:readConversationPage'>
type PayloadRequest = WorkspaceRequest<'workspace:readWorkspacePayload'>

const rpcKeys = Object.keys(WorkspaceRpcGroup.requests)

const event = (sequence: number) => ({
  sequence,
  schemaVersion: 1,
  kind: 'runQueued',
  runId: 'run-1',
  taskId: 'task-1',
  generation: 1,
  occurredAt: '2026-10-30T12:00:00Z',
  data: {},
})

const connectionLayer = Layer.succeed(RendererConnection, {
  current: Effect.succeed({ _tag: 'Connected' as const, generation: 1 }),
  changes: Stream.empty,
} as never)

async function waitUntil(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000
  while (!check() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5))
  expect(check()).toBe(true)
}

const settle = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function sha256Hex(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/** A workspace RPC server over `events` 1..lastSequence that serves only the two reads these atoms make. */
async function startHarness() {
  const server = { lastSequence: 250, failNextPage: false, pages: [] as PageRequest[] }
  const payloadEvent = event(7)
  const payloadJson = JSON.stringify(payloadEvent)
  const digest = await sha256Hex(canonicalPayload(payloadEvent as never))

  const handlers: Record<string, (request: never) => unknown> = Object.fromEntries(
    rpcKeys.map(key => [key, () => Effect.die(new Error(`unexpected ${key}`))]),
  )
  handlers['workspace:events'] = () => Stream.never
  handlers['workspace:readConversationPage'] = (request: PageRequest) =>
    Effect.suspend(() => {
      server.pages.push(request)
      if (server.failNextPage) {
        server.failNextPage = false
        return Effect.fail(new WorkspaceRpcError({ code: 'x', message: 'boom' } as never))
      }
      const through = request.throughSequence ?? server.lastSequence
      const all = Array.from({ length: through }, (_, index) => index + 1)
      if (request.direction === 'backward') {
        const below = all.filter(sequence => request.beforeSequence === undefined || sequence < request.beforeSequence)
        const page = below.slice(-request.limit)
        const hasMore = below.length > page.length
        return Effect.succeed({
          items: page.map(sequence => ({ event: event(sequence) })),
          highWatermark: through,
          hasMore,
          nextAfterSequence: null,
          nextBeforeSequence: hasMore ? page[0] : null,
        })
      }
      const above = all.filter(sequence => sequence > request.afterSequence)
      const page = above.slice(0, request.limit)
      const hasMore = above.length > page.length
      return Effect.succeed({
        items: page.map(sequence => ({ event: event(sequence) })),
        highWatermark: through,
        hasMore,
        nextAfterSequence: hasMore ? page.at(-1) : null,
      })
    })
  // Two chunks: the first half, then the rest.
  handlers['workspace:readWorkspacePayload'] = (request: PayloadRequest) =>
    Effect.sync(() => {
      const half = Math.ceil(payloadJson.length / 2)
      const start = request.afterOffset
      const end = start === 0 ? half : payloadJson.length
      return {
        json: payloadJson.slice(start, end),
        total: payloadJson.length,
        nextAfterOffset: end < payloadJson.length ? end : null,
        truncated: end < payloadJson.length,
      }
    })

  const client = AtomRpc.Service<object>()('test/WorkspaceOnly', {
    group: WorkspaceRpcGroup,
    protocol: Layer.empty,
    runtime: Atom.context(),
    makeEffect: RpcTest.makeClient(WorkspaceRpcGroup, { flatten: true }).pipe(
      Effect.provide(WorkspaceRpcGroup.toLayer(handlers as never)),
    ),
  } as never) as never
  const registry = AtomRegistry.make()
  const atoms = createWorkspaceAtoms(client, {
    runtime: Atom.context(),
    layer: connectionLayer as never,
    events: () => Stream.never,
  })
  const key = conversationInstanceKey('c1' as never, 'i1')
  const transcript = atoms.conversationTranscriptAtom(key)
  const state = () => registry.get(transcript)
  const sequences = () => state().items.map(item => item.event.sequence)
  const applyThrough = (sequence: number) => {
    server.lastSequence = sequence
    registry.set(atoms.workspaceProjectionAtom, {
      ...registry.get(atoms.workspaceProjectionAtom),
      lastAppliedSequence: sequence,
    })
  }
  applyThrough(250)
  const unmounts = [registry.mount(atoms.conversationTranscriptDriverAtom(key)), registry.mount(transcript)]
  return {
    server,
    atoms,
    registry,
    key,
    digest,
    state,
    sequences,
    applyThrough,
    askOlder: () => registry.set(transcript, undefined),
    dispose: () => {
      for (const unmount of unmounts) unmount()
      registry.dispose()
    },
  }
}

describe('conversation transcript atoms', () => {
  it('opens on the tail, pages older history on request, and stops at the oldest page', async () => {
    const harness = await startHarness()
    try {
      const { state, sequences, server } = harness
      await waitUntil(() => state().settled)
      expect(sequences()[0]).toBe(151)
      expect(sequences().at(-1)).toBe(250)
      expect(state().olderRequest).not.toBeNull()
      expect(state().activeRequest).toBeNull()
      expect(state().highWatermark).toBe(250)

      harness.askOlder()
      await waitUntil(() => sequences()[0] === 51 && state().activeRequest === null)
      harness.askOlder()
      await waitUntil(() => sequences()[0] === 1 && state().activeRequest === null)
      expect(state().olderRequest).toBeNull()
      expect(sequences()).toHaveLength(250)

      const reads = server.pages.length
      harness.askOlder()
      await settle(30)
      expect(server.pages).toHaveLength(reads)
    } finally {
      harness.dispose()
    }
  })

  it('catches up over several forward pages when the projection moves past the watermark', async () => {
    const harness = await startHarness()
    try {
      const { state, sequences } = harness
      await waitUntil(() => state().settled)
      harness.applyThrough(420)
      await waitUntil(() => sequences().at(-1) === 420 && state().activeRequest === null)
      expect(state().highWatermark).toBe(420)
      expect(sequences()).toHaveLength(270)
      expect(new Set(sequences()).size).toBe(sequences().length)
    } finally {
      harness.dispose()
    }
  })

  it('keeps the failed request and retries it on the next event', async () => {
    const harness = await startHarness()
    try {
      const { state, sequences, server } = harness
      await waitUntil(() => state().settled)
      server.failNextPage = true
      harness.applyThrough(255)
      await waitUntil(() => state().failure !== null)
      expect(state().activeRequest).not.toBeNull()
      expect(state().settled).toBe(false)
      await settle(30)
      expect(state().failure).not.toBeNull()

      harness.applyThrough(256)
      await waitUntil(() => state().failure === null && state().activeRequest === null && sequences().at(-1) === 256)
      expect(state().settled).toBe(true)
    } finally {
      harness.dispose()
    }
  })

  it('loads a chunked payload, verifies its digest, and rejects a mismatch', async () => {
    const harness = await startHarness()
    try {
      const { atoms, registry, key } = harness
      const payloads = () => registry.get(atoms.conversationPayloadsAtom(key))
      const load = atoms.loadConversationPayloadAtom(key)
      const unmounts = [registry.mount(atoms.conversationPayloadsAtom(key)), registry.mount(load)]

      const target = { reference: { kind: 'event', id: '7', digest: harness.digest } as never, owner: 'event:7' }
      registry.set(load, target)
      expect(payloads().active).toEqual(target)
      await waitUntil(() => payloads().results.entries.size === 1)
      const loaded = [...payloads().results.entries.values()][0]
      expect(loaded?.value.error).toBeNull()
      expect((loaded?.value.value as { sequence: number }).sequence).toBe(7)
      await waitUntil(() => !registry.get(load).waiting)

      registry.set(load, {
        reference: { kind: 'event', id: '7', digest: 'f'.repeat(64) } as never,
        owner: 'event:8',
      })
      await waitUntil(() => payloads().results.entries.size === 2)
      const rejected = [...payloads().results.entries.values()][1]
      expect(rejected?.value.error).toBe('Payload digest did not match its reference.')
      for (const unmount of unmounts) unmount()
    } finally {
      harness.dispose()
    }
  })
})
