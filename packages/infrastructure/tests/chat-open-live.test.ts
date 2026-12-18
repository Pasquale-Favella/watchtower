import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import { ChatMessageService } from '@watchtower/core/application/commands/chat-message-service'
import type { DelegationCallerScope } from '@watchtower/core/application/commands/delegation-service'
import { ExecutionService } from '@watchtower/core/application/commands/execution-service'
import { AgentDriver, type AgentDriverSession } from '@watchtower/core/ports/agent-driver'
import { AgentDriverRegistry } from '@watchtower/core/ports/agent-driver-registry'
import { CheckoutResolver } from '@watchtower/core/ports/checkout-resolver'
import { HarnessConnectionResolver } from '@watchtower/core/ports/harness-connections'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { chatMessageBody } from '@watchtower/shared/chat-message-text'
import { CHAT_OPEN_MAX_PER_RUN, type ChatMessageError } from '@watchtower/shared/schemas/chat-messages'
import type { AgentCapabilities, AgentDriverEvent } from '@watchtower/shared/schemas/execution'
import type { BeginRunCommand, DispatchClaim } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'

import { harnessInstallationGateLayer } from '../src/agent-harnesses/maintenance/installation-gate.js'
import { IdGeneratorLive } from '../src/platform/id-generator-live.js'
import { WorkspaceStoreLive } from '../src/sqlite/workspace/workspace-store.js'

const ts = '2026-12-01T10:00:00Z'
const project = { id: 'p-1' as never, name: 'Project', repositoryIdentity: 'repo:one', createdAt: ts, updatedAt: ts }
const checkout = { id: 'co-1' as never, kind: 'main' as const, path: 'C:/repo', createdAt: ts }
const otherProject = {
  id: 'p-2' as never,
  name: 'Other project',
  repositoryIdentity: 'repo:two',
  createdAt: ts,
  updatedAt: ts,
}
const otherCheckout = { id: 'co-2' as never, kind: 'main' as const, path: 'C:/other', createdAt: ts }

const openerCommand: BeginRunCommand = {
  commandId: 'cmd-opener',
  issuedAt: ts,
  runId: 'run-opener' as never,
  taskId: 't-opener' as never,
  conversationId: 'c-opener' as never,
  checkoutId: checkout.id,
  provisionalAgentSessionId: 'session-opener',
  generation: 1,
  driverId: 'test-driver',
  connectionId: 'connection-1',
  modelId: 'model-a',
  modeId: 'high',
  accessMode: 'auto',
  prompt: 'Review the release notes',
}
const opener: DelegationCallerScope = {
  projectId: project.id,
  taskId: openerCommand.taskId,
  conversationId: openerCommand.conversationId,
  runId: openerCommand.runId,
  accessMode: 'auto',
}

const connections = [
  {
    id: 'connection-1',
    label: 'Agent',
    driverId: 'test-driver',
    models: [
      {
        id: 'model-a',
        label: 'Model A',
        modes: [
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High' },
        ],
      },
      { id: 'model-b', label: 'Model B' },
    ],
  },
  // Never inspected: any named model is taken as given.
  { id: 'connection-2', label: 'Second agent', driverId: 'test-driver' },
]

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

const failure = <A>(effect: Effect.Effect<A, ChatMessageError>) =>
  Effect.flip(effect).pipe(Effect.map(error => ({ code: error.code, message: error.message })))

describe('chat_open over the real execution service', () => {
  it.live(
    'opens a chat that runs, reports back to its opener and wakes it',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const releaseOpener = yield* Deferred.make<undefined>()
          const releaseOpened = yield* Deferred.make<undefined>()
          const openerSubmitted = yield* Deferred.make<undefined>()
          const openedSubmitted = yield* Deferred.make<string>()
          const openerWoken = yield* Deferred.make<string>()
          const finished = yield* Queue.unbounded<DispatchClaim>()
          const prompts = new Map<string, string>()
          const box: { chats?: ChatMessageService['Service'] } = {}

          /** A session whose script is chosen from the prompt it is submitted. */
          const sessionFor = (runId: string, nativeSessionId = `native-${runId}`): AgentDriverSession => {
            const script = Deferred.makeUnsafe<Stream.Stream<AgentDriverEvent>>()
            const after = (gate: Deferred.Deferred<undefined>, events: ReadonlyArray<AgentDriverEvent>) =>
              Stream.concat(
                Stream.fromIterable<AgentDriverEvent>([{ kind: 'turnStarted' }]),
                Stream.fromEffect(Deferred.await(gate)).pipe(Stream.flatMap(() => Stream.fromIterable(events))),
              )
            return {
              identity: { nativeSessionId, generation: 1 },
              capabilities,
              submit: input =>
                Effect.gen(function* () {
                  const prompt = input.messages.map(message => message.content).join('\n')
                  prompts.set(runId, prompt)
                  if (runId === openerCommand.runId) {
                    yield* Deferred.succeed(openerSubmitted, undefined)
                    yield* Deferred.succeed(script, after(releaseOpener, [{ kind: 'turnCompleted' }]))
                  } else if (prompt.includes('CSV export') && !prompt.includes('Dates are UTC now')) {
                    yield* Deferred.succeed(openedSubmitted, runId)
                    yield* Deferred.succeed(
                      script,
                      after(releaseOpened, [{ kind: 'textDelta', text: 'CSV fixed' }, { kind: 'turnCompleted' }]),
                    )
                  } else {
                    if (prompt.includes('Dates are UTC now')) yield* Deferred.succeed(openerWoken, prompt)
                    yield* Deferred.succeed(
                      script,
                      Stream.fromIterable<AgentDriverEvent>([{ kind: 'turnStarted' }, { kind: 'turnCompleted' }]),
                    )
                  }
                  return { nativeSessionId, nativeTurnId: `turn-${runId}`, generation: 1 }
                }),
              events: () => Stream.fromEffect(Deferred.await(script)).pipe(Stream.flatMap(events => events)),
              interrupt: () => Effect.succeed({ acknowledged: true, termination: 'stillRunning' as const }),
              steer: () => Effect.succeed({ outcome: 'accepted' as const }),
              respond: () => Effect.succeed({ outcome: 'accepted' as const }),
              reconcile: () => Stream.empty,
            }
          }

          const base = Layer.mergeAll(
            WorkspaceStoreLive({ filename: ':memory:' }),
            Layer.succeed(
              AgentDriverRegistry,
              AgentDriverRegistry.fromDrivers([
                AgentDriver.of({
                  driverId: 'test-driver',
                  accessModes: ['approval-required', 'auto-accept-edits', 'auto'],
                  connect: options =>
                    Effect.succeed({
                      identity: {
                        id: (options as { readonly connectionId: string }).connectionId,
                        driverId: 'test-driver',
                        authentication: 'authenticated',
                      },
                      discover: () => Effect.succeed(capabilities),
                      openSession: context => Effect.succeed(sessionFor(context.runId ?? 'unknown-run')),
                      loadSession: (context, request) =>
                        Effect.succeed(sessionFor(context.runId ?? 'unknown-run', request.nativeSessionId)),
                      close: () => Effect.void,
                    }),
                }),
              ]),
            ),
            Layer.succeed(
              HarnessConnectionResolver,
              HarnessConnectionResolver.of({ resolve: connectionId => Effect.succeed({ connectionId }) }),
            ),
            Layer.succeed(
              CheckoutResolver,
              CheckoutResolver.of({
                resolve: path =>
                  Effect.succeed({
                    canonicalPath: path,
                    kind: 'main',
                    repositoryIdentity:
                      path === otherCheckout.path ? otherProject.repositoryIdentity : project.repositoryIdentity,
                    mainCheckoutPath: path,
                    branch: 'main',
                    headRevision: null,
                    dirty: { trackedChanges: 0, untrackedCount: 0, ignoredCount: 0 },
                  }),
                createIsolatedWorktree: () => Effect.die('Unexpected worktree creation'),
                removeWorktree: () => Effect.die('Unexpected worktree removal'),
              }),
            ),
            NodeFileSystem.layer,
            NodePath.layer,
            IdGeneratorLive,
            harnessInstallationGateLayer,
          )
          const execution = ExecutionService.layer({
            ownerEpoch: 7,
            onRunFinished: claim =>
              (box.chats?.runFinished(claim) ?? Effect.void).pipe(Effect.andThen(Queue.offer(finished, claim))),
          }).pipe(Layer.provideMerge(base))
          const services = ChatMessageService.layer({
            ownerEpoch: 7,
            loadConnections: () => Effect.succeed(connections),
          }).pipe(Layer.provideMerge(execution))
          const context = yield* Layer.build(services)
          const store = Context.get(context, WorkspaceStore)
          const executionService = Context.get(context, ExecutionService)
          const chats = Context.get(context, ChatMessageService)
          box.chats = chats
          const nextFinished = Queue.take(finished).pipe(Effect.timeout('10 seconds'))

          yield* store.registerProject({ project, mainCheckout: checkout })
          yield* store.registerProject({ project: otherProject, mainCheckout: otherCheckout })
          yield* store.createTask({
            task: { id: openerCommand.taskId, projectId: project.id, title: 'Release', description: '', createdAt: ts },
            conversation: { id: openerCommand.conversationId, title: 'Release notes', createdAt: ts },
          })
          yield* executionService.start(openerCommand)
          yield* Deferred.await(openerSubmitted).pipe(Effect.timeout('5 seconds'))

          // The opener lists what it can choose, and what an omitted choice inherits.
          const choices = yield* chats.capabilities(opener)
          expect(choices).toMatchObject({
            accessMode: 'auto',
            current: { project: 'p-1', connection: 'connection-1', model: 'model-a', effort: 'high' },
            projects: [
              { id: 'p-1', name: 'Project', current: true },
              { id: 'p-2', name: 'Other project', current: false },
            ],
            opensLeft: CHAT_OPEN_MAX_PER_RUN,
          })
          expect(choices.connections.map(item => item.connectionId)).toEqual(['connection-1', 'connection-2'])

          // Opened with every choice inherited: same project, checkout, connection, model, effort and access.
          const opened = yield* chats.open(opener, {
            message: 'Fix the CSV export timezone bug in src/export/csv.ts.',
            reportBack: true,
            clientRequestId: 'csv',
          })
          expect(opened).toMatchObject({
            delivery: 'started',
            project: 'Project',
            title: 'Fix the CSV export timezone bug in src/export/csv.ts.',
            accessMode: 'auto',
            connection: 'connection-1',
            model: 'model-a',
            effort: 'high',
          })
          expect(opened.link).toBe(`[${opened.title}](watchtower-chat://${opened.chat}/${opened.conversation})`)
          const openedRunId = yield* Deferred.await(openedSubmitted).pipe(Effect.timeout('6 seconds'))
          const openedPrompt = prompts.get(openedRunId) ?? ''
          expect(openedPrompt).toContain('[Release notes](watchtower-chat://t-opener/c-opener) opened this chat')
          expect(openedPrompt).toContain('send your result to that chat with chat_send')
          expect(chatMessageBody(openedPrompt)).toBe('Fix the CSV export timezone bug in src/export/csv.ts.')

          const openedSnapshot = yield* store.readTaskSnapshot(opened.chat, 10)
          expect(openedSnapshot.runContexts?.[0]).toMatchObject({
            checkoutId: checkout.id,
            connectionId: 'connection-1',
            modelId: 'model-a',
            modeId: 'high',
            accessMode: 'auto',
          })
          const page = yield* store.readConversationPage(opened.conversation, 0, 50)
          expect(page.items.find(item => item.userMessage)?.userMessage).toMatchObject({
            origin: 'chat',
            chatSender: { taskId: 't-opener', conversationId: 'c-opener', runId: 'run-opener', hop: 1 },
          })
          // The link shows both ways.
          expect((yield* store.readTaskDetail(opened.chat)).openedFrom).toEqual({
            taskId: 't-opener',
            conversationId: 'c-opener',
            runId: 'run-opener',
            depth: 1,
          })
          expect((yield* store.readTaskDetail(opener.taskId)).openedChats).toEqual([
            expect.objectContaining({ taskId: opened.chat, conversationId: opened.conversation, title: opened.title }),
          ])

          // A retry with the same key finds the same chat and starts nothing more.
          const retried = yield* chats.open(opener, {
            message: 'Fix the CSV export timezone bug in src/export/csv.ts.',
            reportBack: true,
            clientRequestId: 'csv',
          })
          expect(retried).toMatchObject({ chat: opened.chat, delivery: 'existing' })
          expect((yield* store.readTaskSnapshot(opened.chat, 10)).runs).toHaveLength(1)

          // Another project, connection and model, named by name; the catalog of connection-2 is unknown.
          const elsewhere = yield* chats.open(opener, {
            message: 'Bump the shared lint config.',
            project: 'other PROJECT',
            connection: 'Second agent',
            model: 'custom-model',
            accessMode: 'approval-required',
          })
          expect(elsewhere).toMatchObject({
            project: 'Other project',
            connection: 'connection-2',
            model: 'custom-model',
            accessMode: 'approval-required',
          })
          expect(elsewhere.effort).toBeUndefined()
          const elsewhereSnapshot = yield* store.readTaskSnapshot(elsewhere.chat, 10)
          expect(elsewhereSnapshot.task.projectId).toBe('p-2')
          expect(elsewhereSnapshot.runContexts?.[0]).toMatchObject({ checkoutId: 'co-2', modelId: 'custom-model' })

          // An override of model and effort on the same connection is checked against its catalog.
          const lowEffort = yield* chats.open(opener, { message: 'Draft the changelog.', effort: 'LOW' })
          expect(lowEffort).toMatchObject({ connection: 'connection-1', model: 'model-a', effort: 'low' })

          // Invalid choices are refused with the valid values, and nothing is created.
          const before = (yield* store.listTasks(project.id)).total
          expect(yield* failure(chats.open(opener, { message: 'x', project: 'Nowhere' }))).toEqual({
            code: 'project-unavailable',
            message: 'No project "Nowhere". Valid projects: Project (p-1), Other project (p-2).',
          })
          expect(yield* failure(chats.open(opener, { message: 'x', connection: 'missing' }))).toMatchObject({
            code: 'connection-unavailable',
            message: expect.stringContaining('connection-1 (Agent), connection-2 (Second agent)'),
          })
          expect(yield* failure(chats.open(opener, { message: 'x', model: 'model-z' }))).toMatchObject({
            code: 'model-unavailable',
            message: expect.stringContaining('Valid models: model-a, model-b.'),
          })
          expect(yield* failure(chats.open(opener, { message: 'x', effort: 'max' }))).toMatchObject({
            code: 'effort-unavailable',
            message: 'Model A has no effort "max". Valid efforts: low, high.',
          })
          expect(yield* failure(chats.open(opener, { message: 'x', model: 'model-b', effort: 'low' }))).toMatchObject({
            code: 'effort-unavailable',
            message: 'Model B offers no effort levels. Omit effort.',
          })
          expect(yield* failure(chats.open(opener, { message: 'x', accessMode: 'full-access' }))).toMatchObject({
            code: 'access-escalation-denied',
          })
          expect((yield* store.listTasks(project.id)).total).toBe(before)

          // The run's opening budget is the limit; the fourth open uses it up.
          yield* chats.open(opener, { message: 'Check the docs links.' })
          expect(yield* failure(chats.open(opener, { message: 'One too many.' }))).toMatchObject({
            code: 'open-limit',
          })
          expect((yield* chats.capabilities(opener)).opensLeft).toBe(0)

          // The opener ends its turn; the opened chat reports back, which starts a turn in the opener.
          yield* Deferred.succeed(releaseOpener, undefined)
          const openedCaller: DelegationCallerScope = {
            projectId: project.id,
            taskId: opened.chat,
            conversationId: opened.conversation,
            runId: openedRunId as never,
            accessMode: 'auto',
          }
          // Wait until the opener's Run is finished, so the report finds it idle.
          while ((yield* nextFinished).taskId !== opener.taskId) continue
          const reported = yield* chats.send(openedCaller, {
            chat: opener.taskId,
            message: 'Dates are UTC now; the CSV test passes.',
            mode: 'auto',
          })
          expect(['started', 'queued']).toContain(reported.delivery)
          const wake = yield* Deferred.await(openerWoken).pipe(Effect.timeout('7 seconds'))
          expect(chatMessageBody(wake)).toBe('Dates are UTC now; the CSV test passes.')
          const openerPage = yield* store.readConversationPage(opener.conversationId, 0, 200)
          expect(
            openerPage.items
              .filter(item => item.userMessage?.origin === 'chat')
              .map(item => item.userMessage?.chatSender),
          ).toEqual([expect.objectContaining({ taskId: opened.chat, hop: 2 })])
          yield* Deferred.succeed(releaseOpened, undefined)
          yield* executionService.stopAll()
        }),
      ),
    30_000,
  )
})
