import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import type { DelegationCallerScope } from '@watchtower/core/application/commands/delegation-service'
import { DirectorService, readDirectorOverview } from '@watchtower/core/application/commands/director-service'
import { ExecutionService } from '@watchtower/core/application/commands/execution-service'
import { AgentDriver, type AgentDriverSession } from '@watchtower/core/ports/agent-driver'
import { AgentDriverRegistry } from '@watchtower/core/ports/agent-driver-registry'
import { CheckoutResolver } from '@watchtower/core/ports/checkout-resolver'
import { HarnessConnectionResolver } from '@watchtower/core/ports/harness-connections'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { chatMessageBody } from '@watchtower/shared/chat-message-text'
import type { DirectorSettings } from '@watchtower/shared/schemas/director'
import { DEFAULT_DIRECTOR_SETTINGS, isDirectorCheckRun } from '@watchtower/shared/schemas/director'
import type { AgentCapabilities, AgentDriverEvent } from '@watchtower/shared/schemas/execution'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Context from 'effect/Context'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'
import * as TestClock from 'effect/testing/TestClock'

import { harnessInstallationGateLayer } from '../src/agent-harnesses/maintenance/installation-gate.js'
import { IdGeneratorLive } from '../src/platform/id-generator-live.js'
import { WorkspaceStoreLive } from '../src/sqlite/workspace/workspace-store.js'

const AGENT = { id: 'connection-1', driverId: 'driver-1' }
const OTHER_CONNECTION = 'connection-2'
const home = { projectId: 'workspace-director-project' as never, checkoutId: 'workspace-director-checkout' as never }
const supported = { support: 'supported' as const, restrictions: [], evidence: [{ source: 'driver' as const }] }
const capabilities: AgentCapabilities = {
  openSession: supported,
  loadSession: supported,
  submit: supported,
  interrupt: supported,
  steer: supported,
  respond: supported,
  reconcile: supported,
  models: [],
  modes: [],
}
const learning: DirectorSettings = {
  ...DEFAULT_DIRECTOR_SETTINGS,
  mode: 'learning',
  projectIds: ['p-1' as never],
  agent: { connectionId: AGENT.id, driverId: AGENT.driverId, modelId: null, modeId: null },
}

const harness = Effect.gen(function* () {
  yield* TestClock.setTime(Date.parse('2026-12-30T10:00:00Z'))
  const submitted = yield* Queue.unbounded<{ readonly runId: string; readonly prompt: string }>()
  const finished = yield* Queue.unbounded<string>()
  const loaded: Array<string> = []
  const scripts = new Map<string, Queue.Queue<AgentDriverEvent>>()
  const scriptOf = (runId: string) =>
    Effect.gen(function* () {
      const existing = scripts.get(runId)
      if (existing) return existing
      const created = yield* Queue.unbounded<AgentDriverEvent>()
      scripts.set(runId, created)
      return created
    })
  const sessionFor = (runId: string, nativeSessionId = `native-${runId}`): AgentDriverSession => ({
    identity: { nativeSessionId, generation: 1 },
    capabilities,
    submit: input =>
      Effect.gen(function* () {
        yield* Queue.offer(yield* scriptOf(runId), { kind: 'turnStarted' })
        yield* Queue.offer(submitted, { runId, prompt: input.messages.map(message => message.content).join('\n') })
        return { nativeSessionId, nativeTurnId: `turn-${runId}`, generation: 1 }
      }),
    events: () => Stream.unwrap(Effect.map(scriptOf(runId), script => Stream.fromQueue(script))),
    interrupt: () => Effect.succeed({ acknowledged: true, termination: 'stillRunning' as const }),
    steer: () => Effect.succeed({ outcome: 'accepted' as const }),
    respond: () => Effect.succeed({ outcome: 'accepted' as const }),
    reconcile: () => Stream.empty,
  })
  const driver = AgentDriver.of({
    driverId: AGENT.driverId,
    connect: ({ connectionId }) =>
      Effect.succeed({
        identity: { id: connectionId, driverId: AGENT.driverId, authentication: 'authenticated' },
        discover: () => Effect.succeed(capabilities),
        openSession: context => Effect.succeed(sessionFor(context.runId ?? 'unknown')),
        loadSession: (context, request) =>
          Effect.sync(() => {
            loaded.push(request.nativeSessionId)
            return sessionFor(context.runId ?? 'unknown', request.nativeSessionId)
          }),
        close: () => Effect.void,
      }),
  })
  const base = Layer.mergeAll(
    WorkspaceStoreLive({ filename: ':memory:' }),
    Layer.succeed(AgentDriverRegistry, AgentDriverRegistry.fromDrivers([driver])),
    Layer.succeed(
      HarnessConnectionResolver,
      HarnessConnectionResolver.of({ resolve: connectionId => Effect.succeed({ connectionId }) }),
    ),
    Layer.succeed(
      CheckoutResolver,
      CheckoutResolver.of({
        resolve: path => Effect.succeed({ canonicalPath: path, kind: 'directory' } as never),
        createIsolatedWorktree: () => Effect.die('Unexpected worktree creation'),
        removeWorktree: () => Effect.die('Unexpected worktree removal'),
      }),
    ),
    NodeFileSystem.layer,
    NodePath.layer,
    IdGeneratorLive,
    harnessInstallationGateLayer,
  )
  const ts = DateTime.formatIso(yield* DateTime.now)
  const prepareHome = Effect.gen(function* () {
    const store = yield* WorkspaceStore
    yield* store.registerProject({
      project: { id: home.projectId, name: 'Director', isDirector: true, createdAt: ts, updatedAt: ts },
      mainCheckout: { id: home.checkoutId, kind: 'directory', path: 'C:/director', createdAt: ts },
    })
    return home
  })
  const context = yield* Layer.build(
    Layer.unwrap(
      Effect.map(WorkspaceStore, store =>
        DirectorService.layer({
          prepareHome: prepareHome.pipe(Effect.provideService(WorkspaceStore, store)),
        }),
      ),
    ).pipe(
      Layer.provideMerge(
        ExecutionService.layer({
          ownerEpoch: 7,
          onRunFinished: claim => Effect.asVoid(Queue.offer(finished, claim.runId)),
        }),
      ),
      Layer.provideMerge(base),
    ),
  )
  const store = Context.get(context, WorkspaceStore)
  const execution = Context.get(context, ExecutionService)
  const director = Context.get(context, DirectorService)

  yield* store.registerProject({
    project: { id: 'p-1' as never, name: 'Storefront', createdAt: ts, updatedAt: ts },
    mainCheckout: { id: 'co-1' as never, kind: 'directory', path: 'C:/one', createdAt: ts },
  })
  const nextSubmitted = Queue.take(submitted)
  /** The tool calls keep the text events apart: consecutive ones are stored as one. */
  const work = (runId: string, steps: number) =>
    Effect.flatMap(scriptOf(runId), script =>
      Queue.offerAll(
        script,
        Array.from({ length: steps }, (_, step) => [
          { kind: 'textDelta' as const, text: `${step} ` },
          { kind: 'toolStarted' as const, toolCallId: `tool-${step}`, name: 'Read' },
        ]).flat(),
      ),
    )
  const complete = (runId: string, answer: string) =>
    Effect.gen(function* () {
      yield* Queue.offerAll(yield* scriptOf(runId), [{ kind: 'textDelta', text: answer }, { kind: 'turnCompleted' }])
      while ((yield* Queue.take(finished)) !== runId);
    })
  const start = (input: {
    readonly run: string
    readonly task: string
    readonly conversation: string
    readonly checkout: string
    readonly prompt: string
    readonly connection?: string
  }) =>
    Effect.flatMap(Effect.map(DateTime.now, DateTime.formatIso), issuedAt =>
      execution.start({
        commandId: `cmd-${input.run}`,
        issuedAt,
        runId: input.run as never,
        taskId: input.task as never,
        conversationId: input.conversation as never,
        checkoutId: input.checkout as never,
        provisionalAgentSessionId: `session-${input.run}`,
        generation: 1,
        driverId: AGENT.driverId,
        connectionId: input.connection ?? AGENT.id,
        prompt: input.prompt,
        accessMode: 'approval-required',
      }),
    )
  const fail = (runId: string) =>
    Effect.gen(function* () {
      yield* Queue.offer(yield* scriptOf(runId), { kind: 'turnFailed', message: 'Connection lost.' })
      while ((yield* Queue.take(finished)) !== runId);
    })
  /** A chat whose agent finished its turn with `answer`. */
  const stoppedChat = (id: string, answer: string) =>
    Effect.gen(function* () {
      yield* store.createTask({
        task: {
          id: `t-${id}` as never,
          projectId: 'p-1' as never,
          title: `Chat ${id}`,
          description: '',
          createdAt: ts,
        },
        conversation: { id: `c-${id}` as never, title: `Chat ${id}`, createdAt: ts },
      })
      yield* start({ run: `r-${id}`, task: `t-${id}`, conversation: `c-${id}`, checkout: 'co-1', prompt: 'Fix it' })
      yield* nextSubmitted
      yield* complete(`r-${id}`, answer)
      yield* TestClock.adjust('5 minutes')
    })
  /** The Run Director's own chat runs now, as the tools see it. */
  const callerOf = (runId: string) =>
    Effect.gen(function* () {
      const chat = yield* store.getDirectorChat()
      if (!chat) return yield* Effect.die('Director has no chat.')
      return {
        ...chat,
        projectId: home.projectId,
        runId: runId as never,
        accessMode: 'approval-required',
      } satisfies DelegationCallerScope
    })
  const check = Effect.gen(function* () {
    expect(yield* director.checkNow).toMatchObject({ _tag: 'started' })
    const run = yield* nextSubmitted
    return { ...run, caller: yield* callerOf(run.runId) }
  })
  const userTurn = (run: string, prompt: string, connection?: string) =>
    Effect.gen(function* () {
      const chat = yield* store.getDirectorChat()
      if (!chat) return yield* Effect.die('Director has no chat.')
      yield* start({
        run,
        task: chat.taskId,
        conversation: chat.conversationId,
        checkout: home.checkoutId,
        prompt,
        ...(connection ? { connection } : {}),
      })
      yield* nextSubmitted
      return yield* callerOf(run)
    })
  return {
    store,
    execution,
    director,
    nextSubmitted,
    loaded,
    work,
    start,
    complete,
    fail,
    stoppedChat,
    check,
    userTurn,
  }
})

describe('DirectorService', () => {
  it.effect('starts no agent without an agent, a project or a stopped chat', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness
        expect(yield* h.director.checkNow).toEqual({ _tag: 'noAgent' })
        yield* h.director.saveSettings({ ...learning, projectIds: [] })
        expect(yield* h.director.checkNow).toEqual({ _tag: 'noProjects' })
        yield* h.director.saveSettings(learning)
        expect(yield* h.director.checkNow).toEqual({ _tag: 'nothingStopped' })
        expect(yield* h.store.getDirectorChat()).toBeNull()
      }),
    ),
  )

  it.effect('proposes in Learning, and the approved text reaches the chat once', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness
        yield* h.stoppedChat('1', 'Shall I run the tests?')
        yield* h.director.saveSettings(learning)
        const run = yield* h.check
        expect(isDirectorCheckRun(run.runId)).toBe(true)
        expect(run.prompt).toContain('"Chat 1" in "Storefront", chat id `t-1`, last run completed')
        expect(yield* h.director.checkNow).toEqual({ _tag: 'busy' })

        const chats = yield* h.director.toolChats(run.caller, false)
        expect(chats.items).toMatchObject([{ chat: 't-1', project: 'Storefront', lastRun: 'completed' }])
        const transcript = yield* h.director.toolRead(run.caller, { chat: 't-1', limit: 10 })
        expect(transcript.messages.map(message => message.text)).toEqual(['Fix it', 'Shall I run the tests?'])

        const proposed = yield* h.director.toolPropose(run.caller, {
          chat: 't-1',
          outcome: 'message',
          reason: 'It asks for a go-ahead.',
          message: 'Yes, run them.',
        })
        expect(proposed).toMatchObject({ status: 'waiting', message: 'Yes, run them.' })
        const again = yield* Effect.flip(h.director.toolSend(run.caller, { chat: 't-1', message: 'Yes, run them.' }))
        expect(again.code).toBe('order-required')
        const dismissal = yield* Effect.flip(h.director.toolDismiss(run.caller, proposed.proposal))
        expect(dismissal.code).toBe('order-required')
        const lesson = yield* Effect.flip(h.director.toolLesson(run.caller, { text: 'Go on.', scope: 'everywhere' }))
        expect(lesson.code).toBe('order-required')
        yield* h.complete(run.runId, 'One proposal.')

        const [waiting] = (yield* readDirectorOverview(h.store)).waiting
        expect(waiting).toMatchObject({
          chatTitle: 'Chat 1',
          directorRunId: run.runId,
          excerpt: 'Shall I run the tests?',
        })
        const approve = h.director.approve(waiting!.id, 'Yes, run all of them.')
        expect(yield* approve).toMatchObject({ status: 'sent', sentMessage: 'Yes, run all of them.' })
        yield* approve
        expect((yield* Effect.flip(h.director.approve(waiting!.id, 'No, wait.'))).code).toBe('chat-moved-on')
        yield* h.execution.wakeQueuedFollowUps()
        const delivered = yield* h.nextSubmitted
        expect(delivered.prompt).toContain('the user approved it')
        expect(chatMessageBody(delivered.prompt)).toBe('Yes, run all of them.')
        const snapshot = yield* h.store.readTaskSnapshot('t-1' as never, 50)
        expect(snapshot.runs).toHaveLength(2)
        expect((yield* readDirectorOverview(h.store)).waiting).toEqual([])
        yield* h.complete(delivered.runId, 'All pass.')
      }),
    ),
  )

  it.effect('teaches a correction to the next check of the chats it covers', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness
        yield* h.stoppedChat('1', 'Done?')
        yield* h.director.saveSettings(learning)
        const run = yield* h.check
        yield* h.director.toolPropose(run.caller, {
          chat: 't-1',
          outcome: 'message',
          reason: 'It waits.',
          message: 'Go on.',
        })
        yield* h.complete(run.runId, 'Proposed.')
        const [waiting] = (yield* readDirectorOverview(h.store)).waiting
        yield* h.director.dismiss(waiting!.id)
        yield* h.director.saveLesson({
          text: 'Ask for the changelog first.',
          scope: { _tag: 'project', projectId: 'p-1' as never },
        })
        yield* h.director.saveLesson({
          text: 'Only for another chat.',
          scope: { _tag: 'chat', taskId: 't-9' as never },
        })
        const paused = yield* h.director.saveLesson({ text: 'Always say please.', scope: { _tag: 'everywhere' } })
        yield* h.director.saveLesson({ text: paused.text, scope: paused.scope, paused: true }, paused.id)

        // A dismissed proposal is not made again for the same turn.
        expect(yield* h.director.checkNow).toEqual({ _tag: 'nothingStopped' })
        yield* h.stoppedChat('2', 'Released?')
        const next = yield* h.check
        expect(next.prompt).toMatch(/Lesson `lesson-[^`]+`: Ask for the changelog first\./)
        expect(next.prompt).not.toContain('Only for another chat.')
        expect(next.prompt).not.toContain('Always say please.')
        yield* h.complete(next.runId, 'Nothing to propose.')
      }),
    ),
  )

  it.effect('sends at once when the user orders it in the chat, and closes the waiting proposal', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness
        yield* h.stoppedChat('1', 'Which name?')
        yield* h.director.saveSettings(learning)
        const run = yield* h.check
        yield* h.director.toolPropose(run.caller, { chat: 't-1', outcome: 'needsUser', reason: 'A naming choice.' })
        yield* h.complete(run.runId, 'It needs you.')
        expect((yield* readDirectorOverview(h.store)).waiting).toHaveLength(1)

        yield* h.stoppedChat('2', 'Done.')
        yield* h.start({ run: 'r-2b', task: 't-2', conversation: 'c-2', checkout: 'co-1', prompt: 'And the docs' })
        yield* h.nextSubmitted
        const caller = yield* h.userTurn('user-run', 'Tell it to use Watchtower')
        const sent = yield* h.director.toolSend(caller, { chat: 't-1', message: 'Use Watchtower.' })
        expect(sent).toMatchObject({ status: 'sent', message: 'Use Watchtower.' })
        expect((yield* readDirectorOverview(h.store)).waiting).toEqual([])
        const outside = yield* Effect.flip(h.director.toolSend(caller, { chat: 't-404', message: 'Hello.' }))
        expect(outside.code).toBe('not-found')
        const working = yield* Effect.flip(h.director.toolSend(caller, { chat: 't-2', message: 'Hello.' }))
        expect(working.code).toBe('chat-not-stopped')
        yield* h.complete('r-2b', 'Documented.')
        yield* h.director.toolLesson(caller, { text: 'Names are Watchtower.', scope: 'chat', chat: 't-1' })
        expect((yield* readDirectorOverview(h.store)).lessons).toMatchObject([
          { text: 'Names are Watchtower.', scope: { _tag: 'chat', taskId: 't-1' }, directorRunId: 'user-run' },
        ])
        yield* h.complete('user-run', 'Sent.')
        const delivered = yield* h.nextSubmitted
        expect(chatMessageBody(delivered.prompt)).toBe('Use Watchtower.')
        yield* h.complete(delivered.runId, 'Renamed.')
      }),
    ),
  )

  it.effect('reads past a turn longer than a page, with what the user wrote during it', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness
        yield* h.stoppedChat('1', 'Ready.')
        yield* h.start({ run: 'r-long', task: 't-1', conversation: 'c-1', checkout: 'co-1', prompt: 'Ship it' })
        yield* h.nextSubmitted
        const watermark = Effect.map(h.store.readConversationPage('c-1' as never, 0, 1), page => page.highWatermark)
        const stored = (yield* watermark) + 500
        yield* h.work('r-long', 250)
        while ((yield* watermark) < stored) yield* TestClock.adjust('10 millis')
        yield* h.execution.steer({
          commandId: 'steer-1',
          issuedAt: DateTime.formatIso(yield* DateTime.now),
          runId: 'r-long' as never,
          ownerEpoch: 7 as never,
          generation: 1,
          message: 'Leave the README alone',
        })
        yield* h.complete('r-long', 'Shipped.')
        yield* h.director.saveSettings(learning)
        const run = yield* h.check
        const read = (query: { limit: number; before?: number }) =>
          h.director.toolRead(run.caller, { chat: 't-1', ...query })

        const whole = yield* read({ limit: 10 })
        expect(whole.messages.map(({ role, text }) => [role, text.slice(0, 22)])).toEqual([
          ['user', 'Fix it'],
          ['agent', 'Ready.'],
          ['user', 'Ship it'],
          ['agent', '0 1 2 3 4 5 6 7 8 9 10'],
          ['user', 'Leave the README alone'],
          ['agent', 'Shipped.'],
        ])
        expect(whole.messages[3]?.text.trim().endsWith(' 249')).toBe(true)
        expect(whole.before).toBeUndefined()

        const latest = yield* read({ limit: 2 })
        expect(latest.messages.map(message => message.text)).toEqual(['Leave the README alone', 'Shipped.'])
        const older = yield* read({ limit: 2, before: latest.before! })
        expect(older.messages.map(message => message.text.slice(0, 7))).toEqual(['Ship it', '0 1 2 3'])
        yield* h.complete(run.runId, 'Read.')
      }),
    ),
  )

  it.effect('continues the session its chat last used, and starts fresh after another connection', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness
        yield* h.stoppedChat('1', 'One?')
        yield* h.director.saveSettings(learning)
        const first = yield* h.check
        yield* h.complete(first.runId, 'Done.')
        yield* TestClock.adjust('1 second')
        yield* h.userTurn('user-run', 'Start over')
        yield* h.complete('user-run', 'Fresh.')
        yield* TestClock.adjust('1 second')
        const second = yield* h.check
        expect(h.loaded).toEqual(['native-user-run'])
        yield* h.complete(second.runId, 'Done.')
        yield* TestClock.adjust('1 second')
        yield* h.userTurn('other-run', 'Try the other one', OTHER_CONNECTION)
        yield* h.complete('other-run', 'Hello.')
        yield* TestClock.adjust('1 second')
        const third = yield* h.check
        expect(h.loaded).toEqual(['native-user-run'])
        yield* h.complete(third.runId, 'Done.')
      }),
    ),
  )

  it.effect('follows an order for a chat too old for a check', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness
        yield* h.stoppedChat('1', 'Later?')
        yield* h.director.saveSettings(learning)
        yield* TestClock.adjust('10 days')
        expect(yield* h.director.checkNow).toEqual({ _tag: 'nothingStopped' })
        yield* h.director.openChat(false)
        const caller = yield* h.userTurn('user-run', 'Tell it to go on')
        expect(yield* h.director.toolSend(caller, { chat: 't-1', message: 'Go on.' })).toMatchObject({ status: 'sent' })
        yield* h.complete('user-run', 'Sent.')
        const delivered = yield* h.nextSubmitted
        yield* h.complete(delivered.runId, 'Going.')
      }),
    ),
  )

  it.effect('keeps one chat, and archives it for a new one only when idle', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness
        const first = yield* h.director.openChat(false)
        expect(yield* h.director.openChat(false)).toEqual(first)
        yield* h.userTurn('user-run', 'Hello')
        expect((yield* Effect.flip(h.director.openChat(true))).code).toBe('busy')
        yield* h.complete('user-run', 'Hi.')
        const second = yield* h.director.openChat(true)
        expect(second.taskId).not.toBe(first.taskId)
        expect(yield* h.store.getDirectorChat()).toEqual(second)
      }),
    ),
  )

  it.effect('refuses a Run outside the Director project', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness
        yield* h.stoppedChat('1', 'Done.')
        const refused = yield* Effect.flip(
          h.director.toolChats(
            {
              projectId: 'p-1' as never,
              taskId: 't-1' as never,
              conversationId: 'c-1' as never,
              runId: 'r-1' as never,
              accessMode: 'approval-required',
            },
            true,
          ),
        )
        expect(refused.code).toBe('caller-not-active')
      }),
    ),
  )

  it.effect('waits before an automatic check, and starts one agent however often the start is repeated', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness
        const start = (id: string) => h.director.scheduledCheck(id as never)
        yield* h.director.saveSettings({ ...learning, projectIds: [] })
        expect(yield* start('s-1')).toMatchObject({ status: 'skipped', reason: 'not-set-up' })
        yield* h.stoppedChat('1', 'Go on?')
        yield* h.director.saveSettings({ ...learning, idleMinutes: 10 })
        expect(yield* start('s-2')).toMatchObject({ status: 'skipped', reason: 'nothing-to-do' })
        expect(yield* h.store.getDirectorChat()).toBeNull()

        yield* TestClock.adjust('5 minutes')
        const started = yield* start('s-3')
        expect(started).toMatchObject({ status: 'started', reason: null })
        const run = yield* h.nextSubmitted
        expect(run.runId).toBe(started.agentRunId)
        expect(isDirectorCheckRun(run.runId)).toBe(true)
        expect(yield* h.director.findScheduledCheck('s-3' as never)).toBe(started.agentRunId)
        expect(yield* h.director.findScheduledCheck('s-4' as never)).toBeNull()
        expect(yield* start('s-4')).toMatchObject({ status: 'skipped', reason: 'busy' })
        yield* h.complete(run.runId, 'Nothing to propose.')
        expect(yield* h.director.findScheduledCheck('s-3' as never)).toBe(started.agentRunId)

        const byHand = yield* h.check
        yield* h.complete(byHand.runId, 'Nothing by hand.')
        const failed = yield* start('s-failed')
        yield* h.nextSubmitted
        yield* h.fail(failed.agentRunId!)

        const second = yield* start('s-5')
        yield* h.nextSubmitted
        yield* h.complete(second.agentRunId!, 'Nothing again.')
        expect(yield* start('s-6')).toMatchObject({ status: 'skipped', reason: 'nothing-to-do' })
        yield* h.director.saveSettings({ ...learning, mode: 'off' })
        expect(yield* start('s-7')).toMatchObject({ status: 'skipped', reason: 'changed' })
        yield* h.director.saveSettings(learning)
        const byUser = yield* h.check
        yield* h.complete(byUser.runId, 'Read again.')
      }),
    ),
  )

  it.effect('tells when the next automatic check is due', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness
        yield* h.director.saveSettings(learning)
        expect(yield* readDirectorOverview(h.store)).toMatchObject({
          nextCheckAt: Date.parse('2026-12-30T10:30:00Z'),
          lastCheck: null,
        })
        yield* h.director.saveSettings({ ...learning, mode: 'off' })
        expect((yield* readDirectorOverview(h.store)).nextCheckAt).toBeNull()
      }),
    ),
  )

  it.effect('answers by itself in Autonomous, and leaves the fourth message in a row to the user', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness
        yield* h.stoppedChat('1', 'Go on?')
        yield* h.director.saveSettings({ ...learning, mode: 'autonomous' })
        const lesson = yield* h.director.saveLesson({ text: 'Say yes to tests.', scope: { _tag: 'everywhere' } })
        const answer = Effect.gen(function* () {
          const run = yield* h.check
          const proposed = yield* h.director.toolPropose(run.caller, {
            chat: 't-1',
            outcome: 'message',
            reason: 'It waits.',
            message: 'Go on.',
            lesson: lesson.id,
          })
          yield* h.complete(run.runId, 'Done.')
          yield* TestClock.adjust('1 minute')
          return proposed
        })
        const deliver = Effect.gen(function* () {
          yield* h.execution.wakeQueuedFollowUps()
          const delivered = yield* h.nextSubmitted
          expect(delivered.prompt).toContain('on behalf of the user')
          yield* h.complete(delivered.runId, 'Go on?')
        })
        for (const _ of [1, 2, 3]) {
          expect(yield* answer).toMatchObject({ status: 'sent' })
          yield* deliver
        }
        expect(yield* answer).toMatchObject({ status: 'waiting' })

        const reader = yield* h.userTurn('user-run', 'What did you send?')
        const read = yield* h.director.toolRead(reader, { chat: 't-1', limit: 2 })
        expect(read.messages).toMatchObject([{ role: 'user', from: 'Director', text: 'Go on.' }, { role: 'agent' }])
        yield* h.complete('user-run', 'Three times go on.')

        const { waiting, recent } = yield* readDirectorOverview(h.store)
        expect(recent.filter(item => item.approvedBy === 'director')).toHaveLength(3)
        expect(recent[1]).toMatchObject({ lesson: 'Say yes to tests.', result: { status: 'completed' } })
        yield* h.director.approve(waiting[0]!.id, 'Yes, go on.')
        yield* h.execution.wakeQueuedFollowUps()
        yield* h.complete((yield* h.nextSubmitted).runId, 'Go on?')
        // The approval was the user taking part, so the count starts again.
        expect(yield* answer).toMatchObject({ status: 'sent' })
        yield* deliver
      }),
    ),
  )

  it.effect('sends nothing by itself when the user turned it off during the check', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness
        yield* h.stoppedChat('1', 'Go on?')
        yield* h.director.saveSettings({ ...learning, mode: 'autonomous' })
        const run = yield* h.check
        yield* h.director.saveSettings({ ...learning, mode: 'off' })
        const proposed = yield* h.director.toolPropose(run.caller, {
          chat: 't-1',
          outcome: 'message',
          reason: 'It waits.',
          message: 'Go on.',
        })
        expect(proposed.status).toBe('waiting')
        yield* h.complete(run.runId, 'One proposal.')
      }),
    ),
  )

  it.effect('starts a failed turn again: by itself in a check, on a word of the user in the chat', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness
        yield* h.stoppedChat('1', 'Go on?')
        yield* h.start({ run: 'r-2', task: 't-1', conversation: 'c-1', checkout: 'co-1', prompt: 'Run the tests' })
        yield* h.nextSubmitted
        yield* h.fail('r-2')
        yield* h.director.saveSettings({ ...learning, mode: 'autonomous' })
        const run = yield* h.check
        const retry = { chat: 't-1', outcome: 'retry' as const, reason: 'The connection was lost.' }
        expect(yield* h.director.toolPropose(run.caller, retry)).toMatchObject({ status: 'sent' })
        yield* h.complete(run.runId, 'Done.')
        yield* h.execution.wakeQueuedFollowUps()
        const again = yield* h.nextSubmitted
        expect(chatMessageBody(again.prompt)).toBe('Run the tests')
        yield* h.fail(again.runId)
        const next = yield* h.check
        yield* h.director.toolPropose(next.caller, { chat: 't-1', outcome: 'needsUser', reason: 'It failed twice.' })
        yield* h.complete(next.runId, 'It needs you.')

        const caller = yield* h.userTurn('user-run', 'Look at chat 1')
        expect(yield* h.director.toolSend(caller, { chat: 't-1' })).toMatchObject({ status: 'sent' })
        yield* h.complete('user-run', 'Started again.')
        yield* h.complete((yield* h.nextSubmitted).runId, 'All pass.')
      }),
    ),
  )

  it.effect('changes and forgets a lesson only when the user says so', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness
        yield* h.stoppedChat('1', 'Go on?')
        yield* h.director.saveSettings(learning)
        const lesson = yield* h.director.saveLesson({ text: 'Say yes.', scope: { _tag: 'everywhere' }, paused: true })
        const run = yield* h.check
        expect((yield* Effect.flip(h.director.toolForgetLesson(run.caller, lesson.id))).code).toBe('order-required')
        yield* h.complete(run.runId, 'Done.')

        const caller = yield* h.userTurn('user-run', 'Change that rule')
        const change = { lesson: lesson.id, text: 'Say yes to tests.', scope: 'everywhere' as const }
        yield* h.director.toolLesson(caller, change)
        expect((yield* h.director.toolContext(caller)).lessons).toEqual([
          { id: lesson.id, text: 'Say yes to tests.', scope: 'everywhere', paused: true },
        ])
        expect((yield* readDirectorOverview(h.store)).lessons).toMatchObject([{ directorRunId: 'user-run' }])
        yield* h.director.toolForgetLesson(caller, lesson.id)
        expect((yield* readDirectorOverview(h.store)).lessons).toEqual([])
        expect((yield* Effect.flip(h.director.toolLesson(caller, change))).code).toBe('not-found')
        yield* h.complete('user-run', 'Forgotten.')
      }),
    ),
  )
})
