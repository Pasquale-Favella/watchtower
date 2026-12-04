import { RegistryContext, useAtom, useAtomMount, useAtomSet, useAtomValue } from '@effect/atom-react'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import type * as Atom from 'effect/reactivity/Atom'
import { useCallback, useContext, useEffect, useId, useMemo, useState } from 'react'

import type { RpcQuerySlot } from '@/renderer/stores/atoms/rpc-query.js'
import { pinWindowAtom, querySnapshot, useRemoteQuery } from '@/renderer/stores/hooks/use-remote-query.js'
import type { ConversationId, TaskId } from '@/shared/schemas/workspace.js'

import {
  cancelQueuedFollowUpAtom,
  cloneProjectAtom,
  conversationPayloadsAtom,
  conversationTranscriptAtom,
  conversationTranscriptDriverAtom,
  createProjectAtom,
  createTaskAtom,
  enqueueFollowUpAtom,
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
  setTaskArchivedAtom,
  startRunAtom,
  steerAtom,
  switchBranchAtom,
  workspaceBranches,
  workspaceFollowUps,
  workspaceNativeAgentSessions,
  workspaceProject,
  workspaceProjectionAtom,
  workspaceProjects,
  workspaceRequestResponses,
  workspaceRequests,
  workspaceStatus,
  workspaceSteerIntents,
  workspaceStreamStateAtom,
  workspaceSubscriptionAtom,
  workspaceTask,
  workspaceTaskForChatReference,
  workspaceTasks,
  workspaceTasksForSidebar,
  workspaceTaskSnapshot,
} from './atoms.js'
import { conversationInstanceKey, type PayloadTarget, readFailureMessage } from './conversation-transcript.js'
import { type WorkspaceCommandInput, workspaceQueryKey, type WorkspaceRequest } from './lib.js'
import { WorkspaceQueryScopeContext } from './side-chat/scope-context.js'
import { useWorkspaceOperation } from './use-workspace-operation.js'

function useWorkspaceLifetime() {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, workspaceSubscriptionAtom)
  }, [registry])
}

/** Holds the slot's query open while a request is active; an idle slot holds nothing. */
function retainWorkspaceQueryWhenActive<Request, Value, Error>(
  registry: Parameters<typeof retainWorkspaceQuery>[0],
  slot: RpcQuerySlot<Request, Value, Error> | null,
): (() => void) | undefined {
  return slot === null ? undefined : retainWorkspaceQuery(registry, slot)
}

function useWorkspaceQuery<Request, Value, Error>(slot: RpcQuerySlot<Request, Value, Error>, request: Request | null) {
  useWorkspaceLifetime()
  const registry = useContext(RegistryContext)
  const overrides = useContext(WorkspaceQueryScopeContext)
  const selectedSlot = (overrides?.get(slot) as RpcQuerySlot<Request, Value, Error> | undefined) ?? slot
  const retained = request === null ? null : selectedSlot
  useEffect(() => retainWorkspaceQueryWhenActive(registry, retained), [registry, retained])
  return useRemoteQuery(selectedSlot, request, workspaceQueryKey)
}

/** Activates the one-per-window subscription; unmounting a view never interrupts a Run. */
export function useWorkspaceEvents() {
  useWorkspaceLifetime()
  return { projection: useAtomValue(workspaceProjectionAtom), stream: useAtomValue(workspaceStreamStateAtom) }
}

const statusRequest = {}
export const useWorkspaceStatus = () => useWorkspaceQuery(workspaceStatus, statusRequest)
export const useWorkspaceProjects = (request: WorkspaceRequest<'workspace:listProjects'> | null) =>
  useWorkspaceQuery(workspaceProjects, request)
export const useWorkspaceProject = (request: WorkspaceRequest<'workspace:getProject'> | null) =>
  useWorkspaceQuery(workspaceProject, request)
export const useWorkspaceTasks = (request: WorkspaceRequest<'workspace:listTasks'> | null) =>
  useWorkspaceQuery(workspaceTasks, request)
export function useWorkspaceSidebarTasks(
  projectId: import('@/shared/schemas/workspace.js').ProjectId,
  request: WorkspaceRequest<'workspace:listTasks'> | null,
) {
  useWorkspaceLifetime()
  const registry = useContext(RegistryContext)
  const slot = workspaceTasksForSidebar(projectId, request?.options?.afterId ?? null)
  const selected = useAtomValue(slot.requestAtom)
  const result = useAtomValue(slot.resultAtom)
  const select = useAtomSet(slot.requestAtom)
  const active = request !== null
  useEffect(() => {
    if (!request) return
    const release = retainWorkspaceSidebarQuery(registry, slot)
    select(request)
    return () => {
      select(null)
      release()
    }
  }, [active, registry, request, select, slot])
  if (!request || !selected || workspaceQueryKey(selected) !== workspaceQueryKey(request))
    return querySnapshot(AsyncResult.initial())
  return querySnapshot(result)
}
/**
 * The detail of a chat a chip cites. It reads through its own slot per chat, never the window's `workspaceTask` slot,
 * which belongs to the open chat: sharing it would make the two requests replace each other forever.
 */
export function useWorkspaceChatReferenceTask(taskId: TaskId) {
  useWorkspaceLifetime()
  const registry = useContext(RegistryContext)
  const slot = workspaceTaskForChatReference(taskId)
  const request = useMemo(() => ({ taskId }), [taskId])
  const selected = useAtomValue(slot.requestAtom)
  const result = useAtomValue(slot.resultAtom)
  useEffect(() => retainWorkspaceChatReferenceQuery(registry, slot, request), [registry, request, slot])
  if (!selected || workspaceQueryKey(selected) !== workspaceQueryKey(request))
    return querySnapshot(AsyncResult.initial())
  return querySnapshot(result)
}
export const useWorkspaceTask = (request: WorkspaceRequest<'workspace:readTaskDetail'> | null) =>
  useWorkspaceQuery(workspaceTask, request)
export const useWorkspaceTaskSnapshot = (request: WorkspaceRequest<'workspace:readTaskSnapshot'> | null) =>
  useWorkspaceQuery(workspaceTaskSnapshot, request)
export const useWorkspaceNativeAgentSessions = (
  request: WorkspaceRequest<'workspace:listNativeAgentSessions'> | null,
) => useWorkspaceQuery(workspaceNativeAgentSessions, request)
export const useWorkspacePendingRequests = (request: WorkspaceRequest<'workspace:listPendingRuntimeRequests'> | null) =>
  useWorkspaceQuery(workspaceRequests, request)
export const useWorkspaceRequestResponses = (request: WorkspaceRequest<'workspace:listRequestResponses'> | null) =>
  useWorkspaceQuery(workspaceRequestResponses, request)
export const useWorkspaceSteerIntents = (request: WorkspaceRequest<'workspace:listSteerIntents'> | null) =>
  useWorkspaceQuery(workspaceSteerIntents, request)
export const useWorkspaceQueuedFollowUps = (request: WorkspaceRequest<'workspace:listQueuedFollowUps'> | null) =>
  useWorkspaceQuery(workspaceFollowUps, request)
export const useWorkspaceBranches = (request: WorkspaceRequest<'workspace:listBranches'> | null) =>
  useWorkspaceQuery(workspaceBranches, request)

/** The mounted Conversation's transcript: pages load in order and catch up with new events on their own. */
export function useConversationTranscript(conversationId: ConversationId) {
  useWorkspaceLifetime()
  const key = conversationInstanceKey(conversationId, useId())
  useAtomMount(conversationTranscriptDriverAtom(key))
  const [transcript, askOlderPage] = useAtom(conversationTranscriptAtom(key))
  const loadOlder = useCallback(() => askOlderPage(undefined), [askOlderPage])
  const active = transcript.activeRequest
  const failed = transcript.failure !== null
  return {
    items: transcript.items,
    error: transcript.failure ? readFailureMessage(transcript.failure.error) : null,
    /** No page has landed since the last read started, and that read has not failed. */
    loading: !transcript.settled && !failed,
    settled: transcript.settled,
    busy: active !== null,
    hasOlderHistory: transcript.olderRequest !== null,
    loadingOlder:
      active?.direction === 'backward' && active.beforeSequence !== undefined && !failed && transcript.items.length > 0,
    historyExhausted: transcript.settled && transcript.olderRequest === null && active?.direction !== 'backward',
    loadOlder,
  }
}

/** Full payloads of the mounted Conversation's truncated messages and events, loaded when the reader asks. */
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

function commandStatus(result: AsyncResult.AsyncResult<unknown, unknown>): 'idle' | 'pending' | 'success' | 'error' {
  if (result.waiting) return 'pending'
  if (result._tag === 'Success') return 'success'
  if (result._tag === 'Failure') return 'error'
  return 'idle'
}

function useWorkspaceCommand<Input, Value, Error>(atom: Atom.AtomResultFn<Input, Value, Error>) {
  useWorkspaceLifetime()
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, atom)
  }, [registry, atom])
  const result = useAtomValue(atom)
  const execute = useAtomSet(atom, { mode: 'promise' })
  return {
    execute: (input: Input) => execute(input),
    pending: result.waiting,
    status: commandStatus(result),
    data: Option.getOrNull(AsyncResult.value(result)),
    error: querySnapshot(result).error,
    failure: Option.getOrNull(AsyncResult.error(result)),
  }
}

export const useRegisterProject = () => useWorkspaceCommand(registerProjectAtom)
export const useInitializeProjectGit = () => useWorkspaceCommand(initializeProjectGitAtom)
export const useCreateProject = () => useWorkspaceCommand(createProjectAtom)
export const useCloneProject = () => useWorkspaceCommand(cloneProjectAtom)
export const useCreateTask = () => useWorkspaceCommand(createTaskAtom)
export const useRenameTask = () => useWorkspaceCommand(renameTaskAtom)
export const useSetTaskArchived = () => useWorkspaceCommand(setTaskArchivedAtom)
export const useStartRun = () => useWorkspaceCommand(startRunAtom)
export const useInterruptRun = () => useWorkspaceCommand(interruptAtom)
export const useRespondToRuntimeRequest = () => useWorkspaceCommand(respondAtom)
export const useSteerRun = () => useWorkspaceCommand(steerAtom)
export const useEnqueueFollowUp = () => useWorkspaceCommand(enqueueFollowUpAtom)
export const useCancelQueuedFollowUp = () => useWorkspaceCommand(cancelQueuedFollowUpAtom)
export const usePromoteQueuedFollowUp = () => useWorkspaceCommand(promoteQueuedFollowUpAtom)
export const useSwitchBranch = () => useWorkspaceCommand(switchBranchAtom)
export function useCreateWorktree() {
  useWorkspaceLifetime()
  const run = useWorkspaceOperation(makeCreateWorktreeAtom)
  const [pendingCount, setPendingCount] = useState(0)
  const execute = useCallback(
    async (request: WorkspaceCommandInput<'workspace:createWorktree'>) => {
      setPendingCount(count => count + 1)
      try {
        return await run(request)
      } finally {
        setPendingCount(count => count - 1)
      }
    },
    [run],
  )
  return { execute, pending: pendingCount > 0 }
}

export type {
  WorkspaceAttention,
  WorkspaceProjection,
  WorkspaceRunProjection,
  WorkspaceTaskProjection,
} from './events.js'
export type { WorkspaceCommandInput, WorkspaceRequest, WorkspaceResult } from './lib.js'
