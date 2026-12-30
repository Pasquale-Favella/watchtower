import { RegistryContext, useAtom, useAtomMount, useAtomSet, useAtomValue } from '@effect/atom-react'
import type { DamagedDatabaseInfo } from '@watchtower/shared/schemas/damaged-database'
import type { ConversationId, ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'
import type * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { useCallback, useContext, useEffect, useId, useMemo } from 'react'

import { isolatedCommand } from '@/renderer/platform/atoms/rpc-command.js'
import type { RpcQuerySlot } from '@/renderer/platform/atoms/rpc-query.js'
import { pinWindowAtom, remoteErrorOf, useRemote } from '@/renderer/platform/hooks/use-remote-query.js'
import { type Remote, remoteData, type RemoteError } from '@/renderer/platform/lib/remote.js'

import { conversationInstanceKey, type PayloadTarget } from './conversation/conversation-transcript.js'
import { type WorkspaceCommandInput, type WorkspaceRequest, type WorkspaceResult } from './lib.js'
import { WorkspaceQueryScopeContext } from './side-chat/scope-context.js'
import {
  cancelQueuedFollowUpAtom,
  cloneProjectAtom,
  conversationPayloadsAtom,
  conversationTranscriptAtom,
  conversationTranscriptDriverAtom,
  createProjectAtom,
  createTaskAtom,
  enqueueFollowUpAtom,
  forkConversationAtom,
  initializeProjectGitAtom,
  interruptAtom,
  loadConversationPayloadAtom,
  makeCreateWorktreeAtom,
  promoteQueuedFollowUpAtom,
  registerProjectAtom,
  renameTaskAtom,
  respondAtom,
  retainWorkspaceChatReferenceQuery,
  retainWorkspaceQuery,
  retainWorkspaceSidebarQuery,
  retainWorkspaceSideChatSnapshotQuery,
  setTaskArchivedAtom,
  startRunAtom,
  steerAtom,
  switchBranchAtom,
  workspaceBranchesSlot,
  workspaceFollowUpsSlot,
  workspaceNativeAgentSessionsSlot,
  workspaceProjectionAtom,
  workspaceProjectSlot,
  workspaceProjectsSlot,
  workspaceRequestResponsesSlot,
  workspaceRequestsSlot,
  workspaceStatusSlot,
  workspaceSteerIntentsSlot,
  workspaceStreamStateAtom,
  workspaceSubscriptionAtom,
  workspaceTaskForChatReference,
  workspaceTasksForSidebar,
  workspaceTaskSlot,
  workspaceTaskSnapshotForSideChat,
  workspaceTaskSnapshotSlot,
  workspaceTasksSlot,
} from './workspace-atoms.js'

function useWorkspaceLifetime() {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, workspaceSubscriptionAtom)
  }, [registry])
}

/** An idle slot holds nothing. */
function retainWorkspaceQueryWhenActive<Request, Value, Error>(
  registry: Parameters<typeof retainWorkspaceQuery>[0],
  slot: RpcQuerySlot<Request, Value, Error> | null,
): (() => void) | undefined {
  return slot === null ? undefined : retainWorkspaceQuery(registry, slot)
}

export function useWorkspaceQuery<Request, Value, Error>(
  slot: RpcQuerySlot<Request, Value, Error>,
  request: Request | null,
) {
  useWorkspaceLifetime()
  const registry = useContext(RegistryContext)
  const overrides = useContext(WorkspaceQueryScopeContext)
  const selectedSlot = (overrides?.get(slot) as RpcQuerySlot<Request, Value, Error> | undefined) ?? slot
  const retained = request === null ? null : selectedSlot
  useEffect(() => retainWorkspaceQueryWhenActive(registry, retained), [registry, retained])
  return useRemote(selectedSlot, request)
}

/** For hooks whose atoms follow the event projection: the caller does not re-render on every workspace event. */
export function useWorkspaceSubscription(): void {
  useWorkspaceLifetime()
}

/** One subscription per window; unmounting a view never interrupts a Run. */
export function useWorkspaceEvents() {
  useWorkspaceLifetime()
  return { projection: useAtomValue(workspaceProjectionAtom), stream: useAtomValue(workspaceStreamStateAtom) }
}

const statusRequest = {}
export const useWorkspaceStatus = () => useWorkspaceQuery(workspaceStatusSlot, statusRequest)
/** Null while Workspace can open, and while the status loads. */
export function useWorkspaceDamage(): DamagedDatabaseInfo | null {
  return remoteData(useWorkspaceStatus())?.damaged ?? null
}
export const useWorkspaceProjects = (request: WorkspaceRequest<'workspace:listProjects'> | null) =>
  useWorkspaceQuery(workspaceProjectsSlot, request)
export const useWorkspaceProject = (request: WorkspaceRequest<'workspace:getProject'> | null) =>
  useWorkspaceQuery(workspaceProjectSlot, request)
export const useWorkspaceTasks = (request: WorkspaceRequest<'workspace:listTasks'> | null) =>
  useWorkspaceQuery(workspaceTasksSlot, request)
type TaskListSlot = ReturnType<typeof workspaceTasksForSidebar>
type TaskDetailSlot = ReturnType<typeof workspaceTaskForChatReference>
type TaskSnapshotSlot = ReturnType<typeof workspaceTaskSnapshotForSideChat>

/** A sidebar page holds its request only while its loader is mounted; the merged pages read the slots it selected. */
function retainSidebarPage(
  registry: AtomRegistry.AtomRegistry,
  slot: TaskListSlot,
  request: WorkspaceRequest<'workspace:listTasks'> | null,
): (() => void) | undefined {
  if (request === null) return undefined
  const release = retainWorkspaceSidebarQuery(registry, slot)
  registry.set(slot.requestAtom, request)
  return () => {
    registry.set(slot.requestAtom, null)
    release()
  }
}

function retainChatReference(
  registry: AtomRegistry.AtomRegistry,
  slot: TaskDetailSlot,
  request: WorkspaceRequest<'workspace:readTaskDetail'> | null,
): (() => void) | undefined {
  return request === null ? undefined : retainWorkspaceChatReferenceQuery(registry, slot, request)
}

function retainSideChatSnapshot(
  registry: AtomRegistry.AtomRegistry,
  slot: TaskSnapshotSlot,
  request: WorkspaceRequest<'workspace:readTaskSnapshot'> | null,
): (() => void) | undefined {
  return request === null ? undefined : retainWorkspaceSideChatSnapshotQuery(registry, slot, request)
}

export function useWorkspaceSidebarTasks(
  projectId: ProjectId,
  request: WorkspaceRequest<'workspace:listTasks'> | null,
): Remote<WorkspaceResult<'workspace:listTasks'>> {
  useWorkspaceLifetime()
  return useRemote(workspaceTasksForSidebar(projectId, request?.options?.afterId ?? null), request, retainSidebarPage)
}
/**
 * Uses its own slot per chat: sharing the open chat's `workspaceTaskSlot` would make the two requests replace each
 * other forever.
 */
export function useWorkspaceChatReferenceTask(taskId: TaskId): Remote<WorkspaceResult<'workspace:readTaskDetail'>> {
  useWorkspaceLifetime()
  const request = useMemo(() => ({ taskId }), [taskId])
  return useRemote(workspaceTaskForChatReference(taskId), request, retainChatReference)
}
/** Uses its own slot per Task, never the open chat's. `sideChatRunningCountAtom` reads the same slots. */
export function useWorkspaceSideChatSnapshot(taskId: TaskId): Remote<WorkspaceResult<'workspace:readTaskSnapshot'>> {
  useWorkspaceLifetime()
  const request = useMemo(() => ({ taskId, runLimit: 100 }), [taskId])
  return useRemote(workspaceTaskSnapshotForSideChat(taskId), request, retainSideChatSnapshot)
}
export const useWorkspaceTask = (request: WorkspaceRequest<'workspace:readTaskDetail'> | null) =>
  useWorkspaceQuery(workspaceTaskSlot, request)
export const useWorkspaceTaskSnapshot = (request: WorkspaceRequest<'workspace:readTaskSnapshot'> | null) =>
  useWorkspaceQuery(workspaceTaskSnapshotSlot, request)
export const useWorkspaceNativeAgentSessions = (
  request: WorkspaceRequest<'workspace:listNativeAgentSessions'> | null,
) => useWorkspaceQuery(workspaceNativeAgentSessionsSlot, request)
export const useWorkspacePendingRequests = (request: WorkspaceRequest<'workspace:listPendingRuntimeRequests'> | null) =>
  useWorkspaceQuery(workspaceRequestsSlot, request)
export const useWorkspaceRequestResponses = (request: WorkspaceRequest<'workspace:listRequestResponses'> | null) =>
  useWorkspaceQuery(workspaceRequestResponsesSlot, request)
export const useWorkspaceSteerIntents = (request: WorkspaceRequest<'workspace:listSteerIntents'> | null) =>
  useWorkspaceQuery(workspaceSteerIntentsSlot, request)
export const useWorkspaceQueuedFollowUps = (request: WorkspaceRequest<'workspace:listQueuedFollowUps'> | null) =>
  useWorkspaceQuery(workspaceFollowUpsSlot, request)
export const useWorkspaceBranches = (request: WorkspaceRequest<'workspace:listBranches'> | null) =>
  useWorkspaceQuery(workspaceBranchesSlot, request)

/** `Settled`: the last page landed and no read has started since. */
export type TranscriptRead =
  { readonly _tag: 'Loading' } | { readonly _tag: 'Failed'; readonly error: RemoteError } | { readonly _tag: 'Settled' }

/** `pending`: unknown until the tail page lands or a forward read settles. `loading` implies more is available. */
export type TranscriptOlderHistory = 'pending' | 'available' | 'loading' | 'exhausted'

/** Catches up with new events on its own. */
export function useConversationTranscript(conversationId: ConversationId) {
  useWorkspaceLifetime()
  const key = conversationInstanceKey(conversationId, useId())
  useAtomMount(conversationTranscriptDriverAtom(key))
  const [transcript, askOlderPage] = useAtom(conversationTranscriptAtom(key))
  const loadOlder = useCallback(() => askOlderPage(undefined), [askOlderPage])
  const active = transcript.activeRequest
  const read: TranscriptRead = transcript.failure
    ? { _tag: 'Failed', error: remoteErrorOf(transcript.failure.error) }
    : transcript.settled
      ? { _tag: 'Settled' }
      : { _tag: 'Loading' }
  const older: TranscriptOlderHistory =
    transcript.olderRequest !== null
      ? active?.direction === 'backward' &&
        active.beforeSequence !== undefined &&
        read._tag !== 'Failed' &&
        transcript.items.length > 0
        ? 'loading'
        : 'available'
      : transcript.settled && active?.direction !== 'backward'
        ? 'exhausted'
        : 'pending'
  return {
    items: transcript.items,
    read,
    older,
    /** Includes a catch-up read behind settled pages. */
    busy: active !== null,
    loadOlder,
  }
}

/** Loaded only when the reader asks. */
export function useConversationPayloads(conversationId: ConversationId) {
  const key = conversationInstanceKey(conversationId, useId())
  const payloads = useAtomValue(conversationPayloadsAtom(key))
  const [load, startLoad] = useAtom(loadConversationPayloadAtom(key))
  const loadPayload = useCallback(
    (reference: PayloadTarget['reference'], owner: string) => startLoad({ reference, owner }),
    [startLoad],
  )
  return { active: payloads.active, results: payloads.results, pending: load.waiting, load: loadPayload }
}

/** `execute` resolves with this run's value; `pending` is true while any run is in flight. */
function useWorkspaceCommand<Input, Value, Error>(atom: Atom.AtomResultFn<Input, Value, Error>) {
  useWorkspaceLifetime()
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, atom)
  }, [registry, atom])
  const pending = useAtomValue(atom, result => result.waiting)
  const execute = useAtomSet(atom, { mode: 'promise' })
  return { execute: (input: Input) => execute(input), pending }
}

export const useRegisterProject = () => useWorkspaceCommand(registerProjectAtom)
export const useInitializeProjectGit = () => useWorkspaceCommand(initializeProjectGitAtom)
export const useCreateProject = () => useWorkspaceCommand(createProjectAtom)
export const useCloneProject = () => useWorkspaceCommand(cloneProjectAtom)
export const useCreateTask = () => useWorkspaceCommand(createTaskAtom)
export const useRenameTask = () => useWorkspaceCommand(renameTaskAtom)
export const useSetTaskArchived = () => useWorkspaceCommand(setTaskArchivedAtom)
export const useStartRun = () => useWorkspaceCommand(startRunAtom)
export const useForkConversation = () => useWorkspaceCommand(forkConversationAtom)
export const useInterruptRun = () => useWorkspaceCommand(interruptAtom)
export const useRespondToRuntimeRequest = () => useWorkspaceCommand(respondAtom)
export const useSteerRun = () => useWorkspaceCommand(steerAtom)
export const useEnqueueFollowUp = () => useWorkspaceCommand(enqueueFollowUpAtom)
export const useCancelQueuedFollowUp = () => useWorkspaceCommand(cancelQueuedFollowUpAtom)
export const usePromoteQueuedFollowUp = () => useWorkspaceCommand(promoteQueuedFollowUpAtom)
export const useSwitchBranch = () => useWorkspaceCommand(switchBranchAtom)
// Own atom per run, so two in flight never resolve with each other's result.
const createWorktreeCommand = isolatedCommand(makeCreateWorktreeAtom)
export function useCreateWorktree() {
  useWorkspaceLifetime()
  const registry = useContext(RegistryContext)
  const inFlight = useAtomValue(createWorktreeCommand.inFlightAtom)
  return {
    execute: (request: WorkspaceCommandInput<'workspace:createWorktree'>) =>
      createWorktreeCommand.run(registry, request),
    pending: inFlight > 0,
  }
}

export type {
  WorkspaceAttention,
  WorkspaceProjection,
  WorkspaceRunProjection,
  WorkspaceTaskProjection,
} from './events.js'
export type { WorkspaceCommandInput, WorkspaceRequest, WorkspaceResult } from './lib.js'
