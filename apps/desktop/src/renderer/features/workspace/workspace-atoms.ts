import { RendererConnection } from '@watchtower/shared/rpc/reconnecting-protocol'
import type { WorkspaceEventFrame, WorkspaceRpcError } from '@watchtower/shared/rpc/workspace'
import type { ConversationForkError, ForkConversationRequest } from '@watchtower/shared/schemas/conversation-forks'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import type { ProjectSetupError } from '@watchtower/shared/schemas/workspace-projects'
import type { WorkspacePayloadReference } from '@watchtower/shared/schemas/workspace-store'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { RpcClientError } from 'effect/rpc/RpcClientError'
import * as Stream from 'effect/Stream'

import { createRpcQuerySlot, type RpcQuerySlot } from '@/renderer/platform/atoms/rpc-query.js'
import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc.js'

import { createWorkspaceIntent, retryWorkspaceIntent } from './commands.js'
import {
  appendPayloadChunk,
  canAskOlderPage,
  canonicalPayloadBytes,
  conversationIdOfInstanceKey,
  type ConversationPayloads,
  initialConversationPayloads,
  initialTranscript,
  landTranscriptPage,
  nextIdleTranscriptRequest,
  PAYLOAD_CHUNK_SIZE,
  type PayloadAssembly,
  payloadFailure,
  type PayloadTarget,
  readFailureMessage,
  rememberPayloadOutcome,
  verifiedPayloadOutcome,
} from './conversation/conversation-transcript.js'
import { deliverConversationSubmission } from './conversation/submission-lifecycle.js'
import { applyWorkspaceFrame, createWorkspaceProjection, workspaceResume } from './events.js'
import { workspaceQueryKey, type WorkspaceRequest } from './lib.js'
import { newChatProjectSlot } from './new-chat/new-chat-atoms.js'
import { createWorkspaceQueryPolling, type WorkspaceQueryRefreshTarget } from './polling.js'

export interface WorkspaceStreamState {
  readonly status: 'inactive' | 'connecting' | 'live' | 'reconnecting' | 'error'
  readonly error: string | null
}
type Client = Effect.Success<typeof ApplicationClient>
type CommandError = WorkspaceRpcError | ProjectSetupError | ConversationForkError | RpcClientError

const waitForWorkspaceConnection = Effect.gen(function* () {
  const connection = yield* RendererConnection
  while ((yield* connection.current)._tag !== 'Connected') {
    yield* Stream.runHead(connection.changes.pipe(Stream.filter(state => state._tag === 'Connected')))
    yield* Effect.yieldNow
  }
})

export interface WorkspaceSubscriptionOptions {
  readonly runtime?: Atom.RegistryRuntimeFactory
  readonly layer?: Layer.Layer<RendererConnection>
  readonly events?: (afterSequence: number) => Stream.Stream<WorkspaceEventFrame, unknown>
}

/**
 * One query slot per key (a cited chat, a side chat's Task), so a per-entity reader never takes over the window's own
 * slot. Every reader of one key shares its slot: the first selects the request and the last clears it, so a reader that
 * unmounts never blanks the others. Past 128 keys, a slot nobody reads is dropped.
 */
function createKeyedQuerySlots<Request, Value, Error>(
  makeSlot: () => RpcQuerySlot<Request, Value, Error>,
  retainPolling: (registry: AtomRegistry.AtomRegistry, slot: RpcQuerySlot<Request, Value, Error>) => () => void,
) {
  const slots = new Map<string, RpcQuerySlot<Request, Value, Error>>()
  const readers = new Map<RpcQuerySlot<Request, Value, Error>, number>()
  const slotFor = (key: string): RpcQuerySlot<Request, Value, Error> => {
    const cached = slots.get(key)
    if (cached) return cached
    const slot = makeSlot()
    slots.set(key, slot)
    if (slots.size > 128) {
      for (const [id, candidate] of slots) {
        if (id === key || readers.has(candidate)) continue
        slots.delete(id)
        break
      }
    }
    return slot
  }
  const retain = (registry: AtomRegistry.AtomRegistry, slot: RpcQuerySlot<Request, Value, Error>, request: Request) => {
    const count = readers.get(slot) ?? 0
    readers.set(slot, count + 1)
    if (count === 0) registry.set(slot.requestAtom, request)
    const release = retainPolling(registry, slot)
    return () => {
      const remaining = (readers.get(slot) ?? 1) - 1
      if (remaining === 0) {
        readers.delete(slot)
        registry.set(slot.requestAtom, null)
      } else readers.set(slot, remaining)
      release()
    }
  }
  return { slotFor, retain, slots: () => [...slots.values()] }
}

/** Descriptors are shared, but every value and subscription belongs to the window's registry. */
export function createWorkspaceAtoms(
  client: typeof ApplicationClient = ApplicationClient,
  options: WorkspaceSubscriptionOptions = {},
) {
  const queryOptions = (selectionId: string) => ({ serializationKey: selectionId })
  const workspaceStatusSlot = createRpcQuerySlot({
    key: workspaceQueryKey,
    query: (_: Record<string, never>, id: string) => client.query('workspace:status', undefined, queryOptions(id)),
  })
  const workspaceProjectsSlot = createRpcQuerySlot({
    key: workspaceQueryKey,
    query: (request: WorkspaceRequest<'workspace:listProjects'>, id: string) =>
      client.query('workspace:listProjects', request, queryOptions(id)),
  })
  const workspaceProjectSlot = createRpcQuerySlot({
    key: workspaceQueryKey,
    query: (request: WorkspaceRequest<'workspace:getProject'>, id: string) =>
      client.query('workspace:getProject', request, queryOptions(id)),
  })
  const workspaceTasksSlot = createRpcQuerySlot({
    key: workspaceQueryKey,
    query: (request: WorkspaceRequest<'workspace:listTasks'>, id: string) =>
      client.query('workspace:listTasks', request, queryOptions(id)),
  })
  const sidebarTaskSlots = new Map<ProjectId, Map<string | null, typeof workspaceTasksSlot>>()
  const sidebarTaskReaders = new Map<typeof workspaceTasksSlot, number>()
  const workspaceTasksForSidebar = (projectId: ProjectId, afterId: string | null) => {
    const projectSlots = sidebarTaskSlots.get(projectId)
    const cached = projectSlots?.get(afterId)
    if (cached) return cached
    const slot = createRpcQuerySlot({
      key: workspaceQueryKey,
      query: (request: WorkspaceRequest<'workspace:listTasks'>, id: string) =>
        client.query('workspace:listTasks', request, queryOptions(id)),
    })
    const nextProjectSlots = projectSlots ?? new Map<string | null, typeof workspaceTasksSlot>()
    nextProjectSlots.set(afterId, slot)
    sidebarTaskSlots.set(projectId, nextProjectSlots)
    if (sidebarTaskSlots.size > 128) {
      for (const [id, pages] of sidebarTaskSlots) {
        if ([...pages.values()].some(candidate => sidebarTaskReaders.has(candidate))) continue
        sidebarTaskSlots.delete(id)
        break
      }
    }
    return slot
  }
  const workspaceTaskSlot = createRpcQuerySlot({
    key: workspaceQueryKey,
    query: (request: WorkspaceRequest<'workspace:readTaskDetail'>, id: string) =>
      client.query('workspace:readTaskDetail', request, queryOptions(id)),
  })
  // One slot per cited chat, so a chat chip never takes over the `workspaceTaskSlot` of the chat that is open.
  const chatReferences = createKeyedQuerySlots(
    () =>
      createRpcQuerySlot({
        key: workspaceQueryKey,
        query: (request: WorkspaceRequest<'workspace:readTaskDetail'>, id: string) =>
          client.query('workspace:readTaskDetail', request, queryOptions(id)),
      }),
    (registry: AtomRegistry.AtomRegistry, slot: WorkspaceQueryRefreshTarget): (() => void) =>
      queryPolling.retain(registry, slot),
  )
  const workspaceTaskForChatReference = chatReferences.slotFor
  const workspaceTaskSnapshotSlot = createRpcQuerySlot({
    key: workspaceQueryKey,
    query: (request: WorkspaceRequest<'workspace:readTaskSnapshot'>, id: string) =>
      client.query('workspace:readTaskSnapshot', request, queryOptions(id)),
  })
  // One snapshot slot per side chat Task, so each side chat row reads its own status beside the open chat's snapshot.
  const sideChatSnapshots = createKeyedQuerySlots(
    () =>
      createRpcQuerySlot({
        key: workspaceQueryKey,
        query: (request: WorkspaceRequest<'workspace:readTaskSnapshot'>, id: string) =>
          client.query('workspace:readTaskSnapshot', request, queryOptions(id)),
      }),
    (registry: AtomRegistry.AtomRegistry, slot: WorkspaceQueryRefreshTarget): (() => void) =>
      queryPolling.retain(registry, slot),
  )
  const workspaceTaskSnapshotForSideChat = sideChatSnapshots.slotFor
  const workspaceNativeAgentSessionsSlot = createRpcQuerySlot({
    key: workspaceQueryKey,
    query: (request: WorkspaceRequest<'workspace:listNativeAgentSessions'>, id: string) =>
      client.query('workspace:listNativeAgentSessions', request, queryOptions(id)),
  })
  const workspaceRequestsSlot = createRpcQuerySlot({
    key: workspaceQueryKey,
    query: (request: WorkspaceRequest<'workspace:listPendingRuntimeRequests'>, id: string) =>
      client.query('workspace:listPendingRuntimeRequests', request, queryOptions(id)),
  })
  const workspaceRequestResponsesSlot = createRpcQuerySlot({
    key: workspaceQueryKey,
    query: (request: WorkspaceRequest<'workspace:listRequestResponses'>, id: string) =>
      client.query('workspace:listRequestResponses', request, queryOptions(id)),
  })
  const workspaceSteerIntentsSlot = createRpcQuerySlot({
    key: workspaceQueryKey,
    query: (request: WorkspaceRequest<'workspace:listSteerIntents'>, id: string) =>
      client.query('workspace:listSteerIntents', request, queryOptions(id)),
  })
  const workspaceFollowUpsSlot = createRpcQuerySlot({
    key: workspaceQueryKey,
    query: (request: WorkspaceRequest<'workspace:listQueuedFollowUps'>, id: string) =>
      client.query('workspace:listQueuedFollowUps', request, queryOptions(id)),
  })
  const workspaceBranchesSlot = createRpcQuerySlot({
    key: workspaceQueryKey,
    query: (request: WorkspaceRequest<'workspace:listBranches'>, id: string) =>
      client.query('workspace:listBranches', request, queryOptions(id)),
  })
  const workspaceProjectionAtom = Atom.keepAlive(Atom.make(createWorkspaceProjection()))
  const workspaceStreamStateAtom = Atom.keepAlive(Atom.make<WorkspaceStreamState>({ status: 'inactive', error: null }))
  const workspaceRuntime = client.runtime.factory(get =>
    Layer.merge(get(client.runtime.layer), options.layer ?? ApplicationProtocolLayer),
  )
  // Registration, task creation and queue edits lack execution events. Only visible,
  // mounted readers of those mutable records need the bounded fallback.
  const fallbackTargets = [
    workspaceStatusSlot,
    workspaceProjectsSlot,
    workspaceProjectSlot,
    workspaceTasksSlot,
    workspaceTaskSlot,
    workspaceTaskSnapshotSlot,
    workspaceNativeAgentSessionsSlot,
    workspaceFollowUpsSlot,
    workspaceRequestResponsesSlot,
    workspaceSteerIntentsSlot,
    // The new-chat draft reads its own project query, which commands such as Initialize Git must also refresh.
    newChatProjectSlot,
  ]
  // Branches change outside the app too, but listing them runs several Git processes, so a mounted strip
  // rereads them when the window comes back or a command runs rather than on every poll.
  const returnTargets = [workspaceBranchesSlot]
  const scopedQueries = new Set<WorkspaceQueryRefreshTarget>()
  const scopedReturnQueries = new Set<WorkspaceQueryRefreshTarget>()
  const registerScopedWorkspaceQueries = (
    targets: readonly WorkspaceQueryRefreshTarget[],
    onReturn: readonly WorkspaceQueryRefreshTarget[] = [],
  ): (() => void) => {
    for (const target of targets) scopedQueries.add(target)
    for (const target of onReturn) scopedReturnQueries.add(target)
    return () => {
      for (const target of targets) scopedQueries.delete(target)
      for (const target of onReturn) scopedReturnQueries.delete(target)
    }
  }
  const queryPolling = createWorkspaceQueryPolling(
    (options.runtime ?? client.runtime.factory)(options.layer ?? ApplicationProtocolLayer),
    {
      targets: () => [
        ...fallbackTargets,
        ...[...sidebarTaskSlots.values()].flatMap(pages => [...pages.values()]),
        ...sideChatSnapshots.slots(),
        ...scopedQueries,
      ],
      returnTargets: () => [...returnTargets, ...scopedReturnQueries],
      beforeRefresh: waitForWorkspaceConnection,
    },
  )
  const retainWorkspaceSidebarQuery = (registry: AtomRegistry.AtomRegistry, slot: typeof workspaceTasksSlot) => {
    sidebarTaskReaders.set(slot, (sidebarTaskReaders.get(slot) ?? 0) + 1)
    const release = queryPolling.retain(registry, slot)
    return () => {
      const remaining = (sidebarTaskReaders.get(slot) ?? 1) - 1
      if (remaining === 0) sidebarTaskReaders.delete(slot)
      else sidebarTaskReaders.set(slot, remaining)
      release()
    }
  }
  const retainWorkspaceChatReferenceQuery = chatReferences.retain
  const retainWorkspaceSideChatSnapshotQuery = sideChatSnapshots.retain
  const refreshWorkspace = (registry: AtomRegistry.AtomRegistry, source: 'command' | 'event') => {
    const targets =
      source === 'command'
        ? [
            ...fallbackTargets,
            ...returnTargets,
            ...scopedReturnQueries,
            workspaceRequestsSlot,
            ...[...sidebarTaskSlots.values()].flatMap(pages => [...pages.values()]),
            ...chatReferences.slots(),
            ...sideChatSnapshots.slots(),
          ]
        : [
            workspaceStatusSlot,
            workspaceProjectsSlot,
            workspaceTasksSlot,
            workspaceTaskSlot,
            workspaceTaskSnapshotSlot,
            workspaceNativeAgentSessionsSlot,
            workspaceRequestsSlot,
            workspaceFollowUpsSlot,
            workspaceRequestResponsesSlot,
            workspaceSteerIntentsSlot,
            ...[...sidebarTaskSlots.values()].flatMap(pages => [...pages.values()]),
            ...chatReferences.slots(),
            ...sideChatSnapshots.slots(),
          ]
    queryPolling.refresh(registry, [...targets, ...scopedQueries])
  }

  const executeCommand = Effect.fnUntraced(function* <Request extends { readonly commandId: string }, Value>(
    input: Omit<Request, 'commandId'> & { readonly commandId?: string },
    send: (rpc: Client, request: Request) => Effect.Effect<Value, CommandError>,
    registry: AtomRegistry.AtomRegistry,
  ) {
    const intent = createWorkspaceIntent(input) as Request
    const rpc = yield* client
    const reconnect = Effect.sleep(100).pipe(Effect.andThen(waitForWorkspaceConnection))
    const result = yield* retryWorkspaceIntent(intent, request => send(rpc, request), reconnect)
    refreshWorkspace(registry, 'command')
    return result
  })

  const makeCommand = <Request extends { readonly commandId: string }, Value>(
    send: (rpc: Client, request: Request) => Effect.Effect<Value, CommandError>,
  ) =>
    workspaceRuntime.fn<Omit<Request, 'commandId'> & { readonly commandId?: string }>()(
      (input, get) => executeCommand(input, send, get.registry),
      { concurrent: true },
    )

  const registerProjectAtom = makeCommand((rpc, request: WorkspaceRequest<'workspace:registerProject'>) =>
    rpc('workspace:registerProject', request),
  )
  const initializeProjectGitAtom = makeCommand((rpc, request: WorkspaceRequest<'workspace:initializeProjectGit'>) =>
    rpc('workspace:initializeProjectGit', request),
  )
  const createProjectAtom = makeCommand((rpc, request: WorkspaceRequest<'workspace:createProject'>) =>
    rpc('workspace:createProject', request),
  )
  const cloneProjectAtom = makeCommand((rpc, request: WorkspaceRequest<'workspace:cloneProject'>) =>
    rpc('workspace:cloneProject', request),
  )
  const createTaskAtom = makeCommand((rpc, request: WorkspaceRequest<'workspace:createTask'>) =>
    rpc('workspace:createTask', request),
  )
  const renameTaskAtom = makeCommand((rpc, request: WorkspaceRequest<'workspace:renameTask'>) =>
    rpc('workspace:renameTask', request),
  )
  const setTaskArchivedAtom = makeCommand((rpc, request: WorkspaceRequest<'workspace:setTaskArchived'>) =>
    rpc('workspace:setTaskArchived', request),
  )
  const startRunAtom = workspaceRuntime.fn<WorkspaceRequest<'workspace:startRun'>>()(
    (input, get) =>
      deliverConversationSubmission(
        get.registry,
        input,
        executeCommand(
          input,
          (rpc, request: WorkspaceRequest<'workspace:startRun'>) => rpc('workspace:startRun', request),
          get.registry,
        ),
      ),
    { concurrent: true },
  )
  // A fork creates a Task, so it refreshes the sidebar like any workspace command (ADR 0056).
  const forkConversationAtom = makeCommand((rpc, request: ForkConversationRequest) =>
    rpc('conversationFork:create', request),
  )
  const interruptAtom = makeCommand((rpc, request: WorkspaceRequest<'workspace:interrupt'>) =>
    rpc('workspace:interrupt', request),
  )
  const respondAtom = makeCommand((rpc, request: WorkspaceRequest<'workspace:respond'>) =>
    rpc('workspace:respond', request),
  )
  const steerAtom = makeCommand((rpc, request: WorkspaceRequest<'workspace:steer'>) => rpc('workspace:steer', request))
  const enqueueFollowUpAtom = makeCommand((rpc, request: WorkspaceRequest<'workspace:enqueueFollowUp'>) =>
    rpc('workspace:enqueueFollowUp', request),
  )
  const cancelQueuedFollowUpAtom = makeCommand((rpc, request: WorkspaceRequest<'workspace:cancelQueuedFollowUp'>) =>
    rpc('workspace:cancelQueuedFollowUp', request),
  )
  const promoteQueuedFollowUpAtom = makeCommand((rpc, request: WorkspaceRequest<'workspace:promoteQueuedFollowUp'>) =>
    rpc('workspace:promoteQueuedFollowUp', request),
  )
  const switchBranchAtom = makeCommand((rpc, request: WorkspaceRequest<'workspace:switchBranch'>) =>
    rpc('workspace:switchBranch', request),
  )
  const makeCreateWorktreeAtom = () =>
    makeCommand((rpc, request: WorkspaceRequest<'workspace:createWorktree'>) =>
      rpc('workspace:createWorktree', request),
    )
  const createWorktreeAtom = makeCreateWorktreeAtom()

  // A mounted Conversation transcript reads its pages in order: the tail page, then forward catch-up pages whenever
  // the window's projection moves past the loaded watermark, and an older page whenever the reader asks for one.
  const transcriptStateAtom = Atom.family((key: string) =>
    Atom.make(initialTranscript(conversationIdOfInstanceKey(key))),
  )
  /** A reader asked for the next older page; it stays asked until an idle transcript starts that read. */
  const transcriptOlderAskedAtom = Atom.family<string, Atom.Writable<boolean>>(() => Atom.make(false))
  const driveTranscript = Effect.fnUntraced(function* (registry: AtomRegistry.AtomRegistry, key: string) {
    const conversationId = conversationIdOfInstanceKey(key)
    const stateAtom = transcriptStateAtom(key)
    const olderAskedAtom = transcriptOlderAskedAtom(key)
    const rpc = yield* client
    // New events, a stream reconnect and a reader's ask each wake an idle (or failed) transcript.
    const wake = yield* Queue.sliding<true>(1)
    const signal = () => {
      Queue.offerUnsafe(wake, true)
    }
    yield* Effect.acquireRelease(
      Effect.sync(() => [
        registry.subscribe(workspaceProjectionAtom, signal),
        registry.subscribe(workspaceStreamStateAtom, signal),
        registry.subscribe(olderAskedAtom, asked => {
          if (asked) signal()
        }),
      ]),
      stops =>
        Effect.sync(() => {
          for (const stop of stops) stop()
        }),
    )
    while (true) {
      const state = registry.get(stateAtom)
      let request = state.activeRequest
      if (request === null) {
        const olderAsked = registry.get(olderAskedAtom)
        if (olderAsked) registry.set(olderAskedAtom, false)
        request = nextIdleTranscriptRequest(
          state,
          conversationId,
          registry.get(workspaceProjectionAtom).lastAppliedSequence,
          olderAsked,
        )
        if (request === null) {
          yield* Queue.take(wake)
          continue
        }
        registry.set(stateAtom, { ...state, activeRequest: request, settled: false })
      } else if (state.failure !== null) {
        yield* Queue.take(wake)
      }
      const page = yield* Effect.exit(rpc('workspace:readConversationPage', request))
      const current = registry.get(stateAtom)
      registry.set(
        stateAtom,
        Exit.isSuccess(page)
          ? landTranscriptPage(current, request, page.value)
          : { ...current, failure: { error: Cause.squash(page.cause) } },
      )
    }
  })
  /** Runs the transcript's reads while mounted; unmounting interrupts the read in flight. */
  const conversationTranscriptDriverAtom = Atom.family((key: string) =>
    workspaceRuntime.atom(get => driveTranscript(get.registry, key)),
  )
  /** Reads the transcript; writing asks for the next older page (queued behind a catch-up read). */
  const conversationTranscriptAtom = Atom.family((key: string) =>
    Atom.writable(
      get => get(transcriptStateAtom(key)),
      context => {
        if (!canAskOlderPage(context.get(transcriptStateAtom(key)))) return
        context.set(transcriptOlderAskedAtom(key), true)
      },
    ),
  )

  const readConversationPayload = Effect.fnUntraced(function* (rpc: Client, reference: WorkspacePayloadReference) {
    let assembly: PayloadAssembly = { json: '', bytes: 0 }
    let afterOffset = 0
    while (true) {
      const page = yield* Effect.exit(
        rpc('workspace:readWorkspacePayload', { reference, afterOffset, limit: PAYLOAD_CHUNK_SIZE }),
      )
      if (Exit.isFailure(page)) return payloadFailure(readFailureMessage(Cause.squash(page.cause)))
      const step = appendPayloadChunk(assembly, page.value)
      if (step._tag === 'failed') return payloadFailure(step.error)
      assembly = step.assembly
      if (step._tag === 'complete') break
      afterOffset = step.afterOffset
    }
    const bytes = canonicalPayloadBytes(assembly.json)
    if (bytes === null) return payloadFailure('Payload was not valid JSON.')
    const digest = yield* Effect.exit(Effect.tryPromise(() => crypto.subtle.digest('SHA-256', bytes)))
    return Exit.isSuccess(digest)
      ? verifiedPayloadOutcome(reference, assembly, digest.value)
      : payloadFailure('Unable to verify payload identity.')
  })
  /** Full payloads loaded for one mounted Conversation, within its cache budget. */
  const conversationPayloadsAtom = Atom.family<string, Atom.Writable<ConversationPayloads>>(() =>
    Atom.make(initialConversationPayloads()),
  )
  /** Loads one payload in chunks and verifies it; a new load replaces the one in flight. */
  const loadConversationPayloadAtom = Atom.family((key: string) =>
    workspaceRuntime.fn<PayloadTarget>()((target, get) =>
      Effect.gen(function* () {
        const payloadsAtom = conversationPayloadsAtom(key)
        get.registry.set(payloadsAtom, { ...get.registry.get(payloadsAtom), active: target })
        const outcome = yield* readConversationPayload(yield* client, target.reference)
        get.registry.set(payloadsAtom, rememberPayloadOutcome(get.registry.get(payloadsAtom), target, outcome))
      }),
    ),
  )

  const makeSubscription = Effect.fnUntraced(function* (
    get: Atom.AtomContext,
    events: (afterSequence: number) => Stream.Stream<WorkspaceEventFrame, unknown>,
  ) {
    const registry = get.registry
    let attempt = 0
    while (true) {
      registry.set(workspaceStreamStateAtom, { status: attempt === 0 ? 'connecting' : 'reconnecting', error: null })
      yield* waitForWorkspaceConnection
      const resume = workspaceResume(registry.get(workspaceProjectionAtom), attempt)
      const result = yield* Effect.exit(
        Effect.scoped(
          Stream.runDrain(
            events(resume.afterSequence).pipe(
              Stream.map(frame => {
                const projected = applyWorkspaceFrame(registry.get(workspaceProjectionAtom), frame)
                registry.set(workspaceProjectionAtom, projected.state)
                if (projected.applied.length > 0) refreshWorkspace(registry, 'event')
                registry.set(workspaceStreamStateAtom, { status: 'live', error: null })
                if (projected.applied.length > 0) attempt = 0
                return !projected.resubscribe
              }),
              Stream.takeWhile(continuous => continuous),
            ),
          ),
        ),
      )
      registry.set(workspaceStreamStateAtom, {
        status: 'reconnecting',
        error: result._tag === 'Failure' ? 'Workspace event connection interrupted. Resuming.' : null,
      })
      yield* Effect.sleep(workspaceResume(registry.get(workspaceProjectionAtom), attempt++).delayMs)
    }
  })
  const injectedEvents = options.events
  const workspaceSubscriptionAtom = injectedEvents
    ? (options.runtime ?? client.runtime.factory)(options.layer ?? ApplicationProtocolLayer).atom(get =>
        makeSubscription(get, injectedEvents),
      )
    : workspaceRuntime.atom(get =>
        Effect.gen(function* () {
          const rpc = yield* client
          return yield* makeSubscription(get, afterSequence => rpc('workspace:events', { afterSequence }))
        }),
      )

  return {
    registerScopedWorkspaceQueries,
    retainWorkspaceQuery: queryPolling.retain,
    retainWorkspaceSidebarQuery,
    retainWorkspaceChatReferenceQuery,
    retainWorkspaceSideChatSnapshotQuery,
    workspaceTaskForChatReference,
    workspaceTaskSnapshotForSideChat,
    workspaceStatusSlot,
    workspaceProjectsSlot,
    workspaceProjectSlot,
    workspaceTasksSlot,
    workspaceTasksForSidebar,
    workspaceTaskSlot,
    workspaceTaskSnapshotSlot,
    workspaceNativeAgentSessionsSlot,
    workspaceRequestsSlot,
    workspaceRequestResponsesSlot,
    workspaceSteerIntentsSlot,
    workspaceFollowUpsSlot,
    workspaceBranchesSlot,
    workspaceProjectionAtom,
    workspaceStreamStateAtom,
    workspaceSubscriptionAtom,
    registerProjectAtom,
    initializeProjectGitAtom,
    createProjectAtom,
    cloneProjectAtom,
    createTaskAtom,
    renameTaskAtom,
    setTaskArchivedAtom,
    startRunAtom,
    forkConversationAtom,
    interruptAtom,
    respondAtom,
    steerAtom,
    enqueueFollowUpAtom,
    cancelQueuedFollowUpAtom,
    promoteQueuedFollowUpAtom,
    switchBranchAtom,
    createWorktreeAtom,
    makeCreateWorktreeAtom,
    conversationTranscriptAtom,
    conversationTranscriptDriverAtom,
    conversationPayloadsAtom,
    loadConversationPayloadAtom,
  }
}

export const {
  registerScopedWorkspaceQueries,
  retainWorkspaceQuery,
  retainWorkspaceSidebarQuery,
  retainWorkspaceChatReferenceQuery,
  retainWorkspaceSideChatSnapshotQuery,
  workspaceTaskForChatReference,
  workspaceTaskSnapshotForSideChat,
  workspaceStatusSlot,
  workspaceProjectsSlot,
  workspaceProjectSlot,
  workspaceTasksSlot,
  workspaceTasksForSidebar,
  workspaceTaskSlot,
  workspaceTaskSnapshotSlot,
  workspaceNativeAgentSessionsSlot,
  workspaceRequestsSlot,
  workspaceRequestResponsesSlot,
  workspaceSteerIntentsSlot,
  workspaceFollowUpsSlot,
  workspaceBranchesSlot,
  workspaceProjectionAtom,
  workspaceStreamStateAtom,
  workspaceSubscriptionAtom,
  registerProjectAtom,
  initializeProjectGitAtom,
  createProjectAtom,
  cloneProjectAtom,
  createTaskAtom,
  renameTaskAtom,
  setTaskArchivedAtom,
  startRunAtom,
  forkConversationAtom,
  interruptAtom,
  respondAtom,
  steerAtom,
  enqueueFollowUpAtom,
  cancelQueuedFollowUpAtom,
  promoteQueuedFollowUpAtom,
  switchBranchAtom,
  createWorktreeAtom,
  makeCreateWorktreeAtom,
  conversationTranscriptAtom,
  conversationTranscriptDriverAtom,
  conversationPayloadsAtom,
  loadConversationPayloadAtom,
} = createWorkspaceAtoms()
