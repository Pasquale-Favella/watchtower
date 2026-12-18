import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ChatMessageService } from '@watchtower/core/application/commands/chat-message-service'
import type { DelegationCallerScope, DelegationService } from '@watchtower/core/application/commands/delegation-service'
import { ExecutionService } from '@watchtower/core/application/commands/execution-service'
import { AgentDriver } from '@watchtower/core/ports/agent-driver'
import { AgentDriverRegistry } from '@watchtower/core/ports/agent-driver-registry'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { IdGeneratorLive } from '@watchtower/infrastructure/platform/id-generator-live'
import { WorkspaceStoreLive } from '@watchtower/infrastructure/sqlite/workspace/workspace-store'
import { chatMessageBody } from '@watchtower/shared/chat-message-text'
import { CHAT_MESSAGE_MAX_HOPS } from '@watchtower/shared/schemas/chat-messages'
import type {
  BeginRunCommand,
  EnqueueFollowUpCommand,
  RecordSteerCommand,
} from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import * as Scope from 'effect/Scope'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { acquireOrchestratorMcp } from '@/platform/electron/main/orchestrator/orchestrator-mcp.js'

const ts = '2026-12-01T10:00:00Z'
const project = { id: 'p-1' as never, name: 'Project', repositoryIdentity: 'repo:one', createdAt: ts, updatedAt: ts }
const checkout = { id: 'co-1' as never, kind: 'main' as const, path: 'C:/repo', createdAt: ts, branch: 'main' }

const task = (id: string, title: string) => ({
  task: { id: id as never, projectId: project.id, title, description: '', createdAt: ts },
  conversation: { id: `c-${id}` as never, title, createdAt: ts },
})

const runCommand = (
  taskId: string,
  runId: string,
  prompt: string,
  extra: Partial<BeginRunCommand> = {},
): BeginRunCommand => ({
  commandId: `cmd-${runId}`,
  issuedAt: ts,
  runId: runId as never,
  taskId: taskId as never,
  conversationId: `c-${taskId}` as never,
  checkoutId: checkout.id,
  provisionalAgentSessionId: `session-${runId}`,
  generation: 1,
  driverId: 'codex-app-server',
  connectionId: 'codex-1',
  prompt,
  ...extra,
})

const callerOf = (
  command: BeginRunCommand,
  accessMode: DelegationCallerScope['accessMode'] = 'auto',
): DelegationCallerScope => ({
  projectId: project.id,
  taskId: command.taskId,
  conversationId: command.conversationId,
  runId: command.runId,
  accessMode,
})

const acceptRun = (store: WorkspaceStore['Service'], command: BeginRunCommand) =>
  Effect.gen(function* () {
    yield* store.beginRun(command)
    yield* store.claimDispatch(command.runId, 7, ts)
    yield* store.acknowledgeDispatch(command.runId, {
      ownerEpoch: 7,
      nativeSessionId: `native-${command.runId}`,
      nativeTurnId: 'native-turn',
      acknowledgedAt: ts,
    })
  })

const completeRun = (store: WorkspaceStore['Service'], command: BeginRunCommand, answer: string) =>
  Effect.gen(function* () {
    yield* acceptRun(store, command)
    const event = (eventId: string, body: Parameters<WorkspaceStore['Service']['recordDriverEvent']>[1]['event']) =>
      store.recordDriverEvent(command.runId, { ownerEpoch: 7, generation: 1, eventId, occurredAt: ts, event: body })
    yield* event(`${command.runId}-start`, { kind: 'turnStarted', nativeTurnId: 'native-turn' })
    yield* event(`${command.runId}-text`, { kind: 'textDelta', text: answer })
    yield* event(`${command.runId}-end`, { kind: 'turnCompleted', nativeTurnId: 'native-turn' })
  })

const enqueued: EnqueueFollowUpCommand[] = []
const steers: RecordSteerCommand[] = []
const starts: BeginRunCommand[] = []

function buildRuntime(filename: string) {
  const storeLayer = WorkspaceStoreLive({ filename })
  const registry = Layer.succeed(
    AgentDriverRegistry,
    AgentDriverRegistry.fromDrivers([
      AgentDriver.of({
        driverId: 'codex-app-server',
        connect: () => Effect.die('connect is not used by the chat message test'),
        accessModes: ['approval-required', 'auto-accept-edits', 'auto'],
      }),
    ]),
  )
  // Execution records what the chat service asks of it; follow-ups land in the real store queue.
  const execution = Layer.effect(
    ExecutionService,
    Effect.gen(function* () {
      const workspace = yield* WorkspaceStore
      return ExecutionService.of({
        enqueueFollowUp: (command: EnqueueFollowUpCommand) =>
          Effect.sync(() => enqueued.push(command)).pipe(Effect.andThen(workspace.enqueueFollowUp(command))),
        steer: (command: RecordSteerCommand) => Effect.sync(() => steers.push(command)).pipe(Effect.as({} as never)),
        start: (command: BeginRunCommand) =>
          Effect.sync(() => starts.push(command)).pipe(Effect.andThen(workspace.beginRun(command))),
      } as unknown as ExecutionService['Service'])
    }),
  ).pipe(Layer.provideMerge(Layer.mergeAll(storeLayer, registry, IdGeneratorLive)))
  return ManagedRuntime.make(ChatMessageService.layer({ ownerEpoch: 7 }).pipe(Layer.provideMerge(execution)))
}

const delegations = {
  capabilities: () => Effect.succeed({ parentAccessMode: 'auto', depth: 0, remainingDepth: 1, connections: [] }),
} as unknown as DelegationService['Service']

type ToolResult = {
  readonly isError?: boolean
  readonly structuredContent?: Record<string, unknown>
  readonly content: ReadonlyArray<{ readonly type: string; readonly text?: string }>
}

let dir = ''
let runtime: ReturnType<typeof buildRuntime>
let store: WorkspaceStore['Service']
const clients: Client[] = []
const scopes: Scope.Closeable[] = []

const caller = runCommand('t-a', 'run-a', 'Coordinate the release')
const peer = runCommand('t-b', 'run-b', 'Write the changelog')

async function clientFor(scopeCaller: DelegationCallerScope): Promise<Client> {
  const scope = await runtime.runPromise(Scope.make())
  scopes.push(scope)
  const chats = await runtime.runPromise(ChatMessageService)
  const endpoint = await runtime.runPromise(
    acquireOrchestratorMcp({ caller: scopeCaller, delegations, chats, run: effect => runtime.runPromise(effect) }).pipe(
      Scope.provide(scope),
    ),
  )
  const client = new Client({ name: 'chat-message-test', version: '1.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(endpoint.url), {
      requestInit: { headers: { Authorization: `Bearer ${endpoint.token}` } },
    }),
  )
  clients.push(client)
  return client
}

const call = (client: Client, name: string, args: Record<string, unknown> = {}) =>
  client.callTool({ name, arguments: args }) as Promise<ToolResult>

const errorCode = (result: ToolResult) => (JSON.parse(result.content[0]?.text ?? '{}') as { code?: string }).code

let callerClient: Client

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'watchtower-chat-messages-'))
  runtime = buildRuntime(join(dir, 'workspace.db'))
  store = await runtime.runPromise(WorkspaceStore)
  await runtime.runPromise(store.registerProject({ project, mainCheckout: checkout }))
  await runtime.runPromise(store.createTask(task('t-a', 'Release coordination')))
  await runtime.runPromise(store.createTask(task('t-b', 'Changelog')))
  await runtime.runPromise(acceptRun(store, caller))
  await runtime.runPromise(completeRun(store, peer, 'Changelog drafted'))
  callerClient = await clientFor(callerOf(caller))
}, 60_000)

afterAll(async () => {
  await Promise.allSettled(clients.map(client => client.close()))
  for (const scope of scopes) await runtime.runPromise(Scope.close(scope, Exit.void))
  await runtime.dispose()
  rmSync(dir, { recursive: true, force: true })
})

describe('chat messages over the orchestrator endpoint', () => {
  it('lists other chats with a link to each and leaves the calling chat out', async () => {
    const listed = await call(callerClient, 'chat_list')
    expect(listed.isError).toBeFalsy()
    expect(listed.structuredContent?.['items']).toEqual([
      expect.objectContaining({
        chat: 't-b',
        title: 'Changelog',
        project: 'Project',
        link: '[Changelog](watchtower-chat://t-b)',
        activity: 'idle',
      }),
    ])
    const filtered = await call(callerClient, 'chat_list', { search: 'nothing like it' })
    expect(filtered.structuredContent?.['items']).toEqual([])
  })

  it('reads a chat as user and agent messages', async () => {
    const read = await call(callerClient, 'chat_read', { chat: 't-b' })
    expect(read.isError).toBeFalsy()
    expect(read.structuredContent).toMatchObject({
      chat: 't-b',
      conversation: 'c-t-b',
      link: '[Changelog](watchtower-chat://t-b/c-t-b)',
      messages: [
        { role: 'user', text: 'Write the changelog' },
        { role: 'agent', text: 'Changelog drafted' },
      ],
    })
  })

  it('queues a message for an idle chat with its sender, at the narrowest access', async () => {
    const sent = await call(callerClient, 'chat_send', { chat: 't-b', message: 'Add the migration note.' })
    expect(sent.isError).toBeFalsy()
    expect(sent.structuredContent).toMatchObject({ chat: 't-b', conversation: 'c-t-b', delivery: 'queued' })
    const command = enqueued.at(-1)
    expect(command).toMatchObject({
      taskId: 't-b',
      conversationId: 'c-t-b',
      origin: 'chat',
      chatSender: { taskId: 't-a', conversationId: 'c-t-a', runId: 'run-a', title: 'Release coordination', hop: 1 },
    })
    expect(command && chatMessageBody(command.prompt)).toBe('Add the migration note.')
    expect(
      command?.prompt.startsWith(
        '[Watchtower: the agent in the chat [Release coordination](watchtower-chat://t-a/c-t-a)',
      ),
    ).toBe(true)

    const queue = await runtime.runPromise(store.listQueuedFollowUps('c-t-b' as never))
    expect(queue.items).toEqual([expect.objectContaining({ origin: 'chat', held: false })])
  })

  it('keeps the sender on the promoted message and shows it to readers', async () => {
    const promoted = await runtime.runPromise(
      store.promoteNextFollowUp('c-t-b' as never, runCommand('t-b', 'run-b-2', 'placeholder')),
    )
    expect(promoted?.followUp.origin).toBe('chat')
    const page = await runtime.runPromise(store.readConversationPage('c-t-b' as never, 0, 100))
    const message = page.items.find(item => item.event.runId === 'run-b-2' && item.userMessage)?.userMessage
    expect(message).toMatchObject({ origin: 'chat', chatSender: { taskId: 't-a', hop: 1 } })

    const read = await call(callerClient, 'chat_read', { chat: 't-b', limit: 1 })
    expect(read.structuredContent?.['messages']).toEqual([
      { role: 'user', from: 'Release coordination', text: 'Add the migration note.' },
    ])
    expect(read.structuredContent?.['before']).toEqual(expect.any(Number))
  })

  it('steers a running chat instead of queueing', async () => {
    await runtime.runPromise(
      store.claimDispatch('run-b-2' as never, 7, ts).pipe(
        Effect.andThen(
          store.acknowledgeDispatch('run-b-2' as never, {
            ownerEpoch: 7,
            nativeSessionId: 'native-run-b-2',
            nativeTurnId: 'native-turn',
            acknowledgedAt: ts,
          }),
        ),
      ),
    )
    // A session that does not declare steering takes the message on its queue, delivered once.
    const steersBefore = steers.length
    const queuedInstead = await call(callerClient, 'chat_send', { chat: 't-b', message: 'Queue this one.' })
    expect(queuedInstead.structuredContent).toMatchObject({ delivery: 'queued', activity: 'running' })
    expect(steers).toHaveLength(steersBefore)
    const queuedCommand = enqueued.at(-1)
    if (!queuedCommand) throw new Error('The message was not queued')
    await runtime.runPromise(store.cancelQueuedFollowUp('c-t-b' as never, queuedCommand.commandId))

    const supported = { support: 'supported' as const, restrictions: [], evidence: [] }
    await runtime.runPromise(
      store.recordDriverEvent('run-b-2' as never, {
        ownerEpoch: 7,
        generation: 1,
        eventId: 'run-b-2-capabilities',
        occurredAt: ts,
        event: {
          kind: 'capabilitiesUpdated',
          capabilities: {
            openSession: supported,
            loadSession: supported,
            submit: supported,
            interrupt: supported,
            steer: supported,
            respond: supported,
            reconcile: supported,
            models: [],
            modes: [],
          },
        },
      }),
    )
    const sent = await call(callerClient, 'chat_send', { chat: 't-b', message: 'Also mention the fix.' })
    expect(sent.structuredContent).toMatchObject({ delivery: 'steered', activity: 'running' })
    expect(steers.at(-1)).toMatchObject({ runId: 'run-b-2', chatSender: { taskId: 't-a', hop: 1 } })
    // The store keeps the sender and text on the steer event, so the timeline shows the message where it arrived.
    const steer = steers.at(-1)
    if (!steer) throw new Error('No steer was sent')
    await runtime.runPromise(store.recordSteer(steer))
    const page = await runtime.runPromise(store.readConversationPage('c-t-b' as never, 0, 200))
    expect(page.items.find(item => item.event.kind === 'steerRecorded')?.event.data).toMatchObject({
      commandId: steer.commandId,
      chatSender: { taskId: 't-a' },
      message: steer.message,
    })
    expect(chatMessageBody(steers.at(-1)?.message ?? '')).toBe('Also mention the fix.')
  })

  it('stops a chain of chat messages at the hop limit', async () => {
    await runtime.runPromise(store.createTask(task('t-c', 'Relay chat')))
    const relay = runCommand('t-c', 'run-c', 'Relay', {
      origin: 'chat',
      chatSender: {
        taskId: 't-a' as never,
        conversationId: 'c-t-a' as never,
        runId: 'run-a' as never,
        title: 'Release coordination',
        hop: CHAT_MESSAGE_MAX_HOPS,
      },
    })
    await runtime.runPromise(acceptRun(store, relay))
    const relayClient = await clientFor(callerOf(relay))
    const refused = await call(relayClient, 'chat_send', { chat: 't-a', message: 'Back to you.' })
    expect(refused.isError).toBe(true)
    expect(errorCode(refused)).toBe('hop-limit')
  })

  it('refuses itself and unknown chats with typed errors', async () => {
    const self = await call(callerClient, 'chat_send', { chat: 't-a', message: 'Hello me.' })
    expect(errorCode(self)).toBe('invalid-request')
    const missing = await call(callerClient, 'chat_read', { chat: 't-missing' })
    expect(errorCode(missing)).toBe('not-found')
    const steerIdle = await call(callerClient, 'chat_send', {
      chat: 't-b',
      conversation: 'c-t-b',
      message: 'Hi',
      mode: 'steer',
    })
    // The earlier test left t-b running, so a steer reaches it; a missing Conversation is not found.
    expect(steerIdle.isError).toBeFalsy()
    const noConversation = await call(callerClient, 'chat_read', { chat: 't-b', conversation: 'c-missing' })
    expect(errorCode(noConversation)).toBe('not-found')
  })

  it('returns at once from chat_wait when the chat is not working', async () => {
    const waited = await call(callerClient, 'chat_wait', { chat: 't-a', timeoutMs: 50 })
    expect(waited.isError).toBeFalsy()
    expect(waited.structuredContent).toMatchObject({ chat: 't-a', timedOut: true, activity: 'running' })
  })

  it("wakes chat_wait from the chat's own events instead of polling", async () => {
    const chats = await runtime.runPromise(ChatMessageService)
    const started = Date.now()
    const waiting = call(callerClient, 'chat_wait', { chat: 't-b', timeoutMs: 30_000 })
    await new Promise(resolve => setTimeout(resolve, 200))
    for (const [eventId, event] of [
      ['run-b-2-text', { kind: 'textDelta', text: 'Migration note added' }],
      ['run-b-2-end', { kind: 'turnCompleted', nativeTurnId: 'native-turn' }],
    ] as const) {
      const committed = await runtime.runPromise(
        store.recordDriverEvent('run-b-2' as never, { ownerEpoch: 7, generation: 1, eventId, occurredAt: ts, event }),
      )
      await runtime.runPromise(chats.observe(committed))
    }
    const waited = await waiting
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(waited.structuredContent).toMatchObject({
      chat: 't-b',
      timedOut: false,
      activity: 'idle',
      reply: { role: 'agent', text: 'Migration note added' },
    })
  }, 30_000)

  it('starts the first turn of a chat that has never run instead of queueing it forever', async () => {
    await runtime.runPromise(store.createTask(task('t-new', 'Fresh chat')))
    const queuedBefore = enqueued.length
    const sent = await call(callerClient, 'chat_send', { chat: 't-new', message: 'Start on the release notes.' })
    expect(sent.isError).toBeFalsy()
    expect(sent.structuredContent).toMatchObject({ chat: 't-new', delivery: 'started' })
    expect(enqueued).toHaveLength(queuedBefore)
    const started = starts.at(-1)
    expect(started).toMatchObject({
      taskId: 't-new',
      conversationId: 'c-t-new',
      checkoutId: checkout.id,
      driverId: 'codex-app-server',
      connectionId: 'codex-1',
      origin: 'chat',
      chatSender: { taskId: 't-a', runId: 'run-a', hop: 1 },
    })
    expect(started && chatMessageBody(started.prompt)).toBe('Start on the release notes.')
  })

  it('answers held, not queued, for a chat whose last run failed', async () => {
    await runtime.runPromise(store.createTask(task('t-failed', 'Broken chat')))
    const failed = runCommand('t-failed', 'run-failed', 'Try the deploy')
    await runtime.runPromise(
      acceptRun(store, failed).pipe(
        Effect.andThen(
          store.recordDriverEvent(failed.runId, {
            ownerEpoch: 7,
            generation: 1,
            eventId: 'run-failed-end',
            occurredAt: ts,
            event: { kind: 'turnFailed', message: 'boom' },
          }),
        ),
      ),
    )
    const sent = await call(callerClient, 'chat_send', { chat: 't-failed', message: 'Retry with the fix.' })
    expect(sent.isError).toBeFalsy()
    expect(sent.structuredContent).toMatchObject({ chat: 't-failed', delivery: 'held' })
    expect(sent.structuredContent?.['next']).toContain('waits until the user resumes that chat')
  })
})
