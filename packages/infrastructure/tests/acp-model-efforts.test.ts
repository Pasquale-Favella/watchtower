import {
  type Agent,
  AgentSideConnection,
  ndJsonStream,
  PROTOCOL_VERSION,
  type SessionConfigOption,
  type SessionModelState,
} from '@agentclientprotocol/sdk'
import { type AgentDriverConnection, type AgentSessionContext } from '@watchtower/core/ports/agent-driver'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Stream from 'effect/Stream'
import * as TestClock from 'effect/testing/TestClock'

import { makeAcpDriver } from '../src/agent-harnesses/drivers/acp/driver.js'

type Levels = readonly string[]

interface FakeAgent {
  readonly defaultModel: string
  /** The answer of each model; `refused` is an error, `late` waits for the next request. */
  readonly models: Readonly<Record<string, Levels | 'refused' | 'late'>>
  readonly effortOption?: { readonly id: string; readonly category?: string }
  readonly deletesSessions?: boolean
  readonly sessionModels?: SessionModelState
}

/** Like an agent that starts a new session on the model of the last one. */
function fakeAgent(options: FakeAgent) {
  const sessions = new Map<string, string>()
  const selected: string[] = []
  const heldBack = Deferred.makeUnsafe<undefined>()
  let release = () => {}
  const defaultModel = () => [...sessions.values()].at(-1) ?? options.defaultModel
  const configOptions = (modelId: string): SessionConfigOption[] => {
    const levels = options.models[modelId]
    return [
      {
        type: 'select',
        id: 'llm',
        name: 'Model',
        category: 'model',
        currentValue: modelId,
        options: Object.keys(options.models).map(id => ({ value: id, name: id })),
      },
      ...(Array.isArray(levels) && levels.length > 0
        ? [
            {
              type: 'select' as const,
              name: 'Effort',
              ...(options.effortOption ?? { id: 'effort', category: 'thought_level' }),
              currentValue: levels[0] as string,
              options: (levels as Levels).map(id => ({ value: id, name: id.toUpperCase() })),
            },
          ]
        : []),
    ]
  }
  const agent: Agent = {
    authenticate: async () => ({}),
    initialize: async () => ({
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: (options.deletesSessions ? { sessionCapabilities: { delete: {} } } : {}) as never,
    }),
    newSession: async () => {
      const sessionId = `native-${sessions.size + 1}`
      const modelId = defaultModel()
      sessions.set(sessionId, modelId)
      return {
        sessionId,
        configOptions: configOptions(modelId),
        ...(options.sessionModels ? { models: options.sessionModels } : {}),
      }
    },
    setSessionConfigOption: async ({ sessionId, configId, value }) => {
      release()
      if (configId !== 'llm') return { configOptions: configOptions(sessions.get(sessionId) ?? '') }
      selected.push(value)
      if (options.models[value] === 'refused') throw new Error('unavailable')
      if (options.models[value] === 'late') {
        const released = new Promise<void>(resolve => {
          release = resolve
        })
        Deferred.doneUnsafe(heldBack, Effect.succeed(undefined))
        await released
      }
      sessions.set(sessionId, value)
      return { configOptions: configOptions(value) }
    },
    extMethod: async (method, params) => {
      if (method !== 'session/delete') throw new Error('unsupported')
      sessions.delete(String(params.sessionId))
      return {}
    },
    prompt: async () => ({ stopReason: 'end_turn' }),
    cancel: async () => {},
  }
  const toAgent = new TransformStream<Uint8Array, Uint8Array>()
  const toClient = new TransformStream<Uint8Array, Uint8Array>()
  const writer = toAgent.writable.getWriter()
  void new AgentSideConnection(() => agent, ndJsonStream(toClient.writable, toAgent.readable))
  const driver = makeAcpDriver({
    clientVersion: 'test',
    transportFactory: () =>
      Effect.succeed({
        input: Stream.fromReadableStream({ evaluate: () => toClient.readable, onError: () => undefined as never }),
        write: bytes => Effect.promise(() => writer.write(bytes)),
        close: () => Effect.void,
      }),
  })
  return {
    connect: driver.connect({ connectionId: 'agent' }),
    selected,
    sessions,
    defaultModel,
    heldBack: Deferred.await(heldBack),
    release: () => release(),
  }
}

const probe = (connection: AgentDriverConnection) =>
  connection.probeCatalog?.() ?? Effect.die(new Error('Missing ACP probe'))

const levelsOf = (models: ReadonlyArray<{ readonly id: string; readonly modes?: ReadonlyArray<{ id: string }> }>) =>
  Object.fromEntries(models.map(model => [model.id, model.modes?.map(mode => mode.id) ?? 'unknown']))

const context = {
  sessionId: 'session',
  projectId: 'project',
  taskId: 'task',
  conversationId: 'conversation',
  checkoutId: 'checkout',
  workspacePath: 'C:/workspace',
  generation: 1,
} as AgentSessionContext

describe('ACP effort levels per model', () => {
  it.effect('asks every model for its own levels when the default model has some', () =>
    Effect.gen(function* () {
      const fake = fakeAgent({
        defaultModel: 'claude-sonnet-5.5',
        models: {
          auto: [],
          'claude-sonnet-5.5': ['low', 'medium', 'high', 'xhigh', 'max'],
          'gpt-6-sol': ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
          'gemini-4-carbon': ['low', 'medium', 'high'],
          'claude-haiku-4.5': [],
        },
      })
      const catalog = yield* probe(yield* fake.connect)
      expect(levelsOf(catalog.models)).toEqual({
        auto: [],
        'claude-sonnet-5.5': ['low', 'medium', 'high', 'xhigh', 'max'],
        'gpt-6-sol': ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
        'gemini-4-carbon': ['low', 'medium', 'high'],
        'claude-haiku-4.5': [],
      })
      expect(fake.sessions.size).toBe(1)
    }),
  )

  it.effect('lists the effort option without levels when only other models have an effort', () =>
    Effect.gen(function* () {
      const fake = fakeAgent({
        defaultModel: 'big-pickle',
        models: { 'big-pickle': [], 'hy4-flash-free': ['none', 'high', 'default'], unheard: ['turbo'] },
      })
      const catalog = yield* probe(yield* fake.connect)
      expect(catalog.models.map(model => model.modes)).toEqual([
        [],
        [
          { id: 'none', label: 'NONE' },
          { id: 'high', label: 'HIGH' },
          { id: 'default', label: 'DEFAULT' },
        ],
        [{ id: 'turbo', label: 'TURBO' }],
      ])
      expect(catalog.configOptions).toEqual([
        { id: 'effort', label: 'Effort', category: 'thought_level', currentValue: '', options: [] },
      ])
    }),
  )

  it.effect('leaves a model that refused unknown', () =>
    Effect.gen(function* () {
      const fake = fakeAgent({ defaultModel: 'a', models: { a: ['low'], b: 'refused', c: ['high'] } })
      const catalog = yield* probe(yield* fake.connect)
      expect(levelsOf(catalog.models)).toEqual({ a: ['low'], b: 'unknown', c: ['high'] })
      expect(fake.defaultModel()).toBe('a')
    }),
  )

  it.effect('leaves a model that answered too late unknown, and never takes its answer for the next one', () =>
    Effect.gen(function* () {
      const fake = fakeAgent({ defaultModel: 'a', models: { a: ['low'], b: 'late', c: ['high'] } })
      const probing = yield* Effect.forkChild(probe(yield* fake.connect))
      yield* fake.heldBack
      yield* TestClock.adjust('2 seconds')
      const catalog = yield* Fiber.join(probing)
      expect(levelsOf(catalog.models)).toEqual({ a: ['low'], b: 'unknown', c: ['high'] })
      expect(fake.selected).toEqual(['b', 'c', 'a'])
      expect(fake.defaultModel()).toBe('a')
    }),
  )

  it.effect('restores the default model of the agent when interrupted, after the request in flight', () =>
    Effect.gen(function* () {
      const fake = fakeAgent({ defaultModel: 'a', models: { a: ['low'], b: 'late', c: ['high'] } })
      const probing = yield* Effect.forkChild(probe(yield* fake.connect))
      yield* fake.heldBack
      const interrupting = yield* Effect.forkChild(Fiber.interrupt(probing), { startImmediately: true })
      expect(fake.selected).toEqual(['b'])
      fake.release()
      yield* Fiber.join(interrupting)
      expect(fake.selected).toEqual(['b', 'a'])
      expect(fake.defaultModel()).toBe('a')
    }),
  )

  it.effect('deletes its session where the agent can', () =>
    Effect.gen(function* () {
      const fake = fakeAgent({ defaultModel: 'a', deletesSessions: true, models: { a: ['low'], b: [] } })
      yield* probe(yield* fake.connect)
      expect(fake.selected).toEqual(['b', 'a'])
      expect(fake.sessions.size).toBe(0)
    }),
  )

  it.effect('recognizes an effort option without a category and publishes the category', () =>
    Effect.gen(function* () {
      const fake = fakeAgent({
        defaultModel: 'a',
        effortOption: { id: 'reasoning_effort' },
        models: { a: ['low'], b: ['high'] },
      })
      const catalog = yield* probe(yield* fake.connect)
      expect(levelsOf(catalog.models)).toEqual({ a: ['low'], b: ['high'] })
      expect(catalog.configOptions?.[0]).toMatchObject({ id: 'reasoning_effort', category: 'thought_level' })
    }),
  )

  it.effect('keeps levels a model advertises beyond those of the current model', () =>
    Effect.gen(function* () {
      const fake = fakeAgent({
        defaultModel: 'a',
        models: { a: ['low'], b: 'refused' },
        sessionModels: {
          currentModelId: 'a',
          availableModels: [
            { modelId: 'a', name: 'a' },
            { modelId: 'b', name: 'b', _meta: { reasoningEfforts: [{ id: 'low' }, { id: 'ultra' }] } },
          ],
        },
      })
      const catalog = yield* probe(yield* fake.connect)
      expect(levelsOf(catalog.models)).toEqual({ a: ['low'], b: ['low', 'ultra'] })
    }),
  )

  it.effect('reports only the config values the agent took', () =>
    Effect.gen(function* () {
      const open = (effort: string) =>
        Effect.gen(function* () {
          const fake = fakeAgent({ defaultModel: 'a', models: { a: ['low', 'max'], b: ['none', 'high'] } })
          const connection = yield* fake.connect
          return yield* connection.openSession({ ...context, modelId: 'b', configValues: { effort } })
        })
      expect((yield* open('max')).appliedConfigValues).toEqual({})
      expect((yield* open('high')).appliedConfigValues).toEqual({ effort: 'high' })
    }),
  )
})
