import { RegistryContext, useAtomSet, useAtomValue } from '@effect/atom-react'
import type { AgentAccessMode } from '@watchtower/shared/schemas/execution'
import type { ConversationId } from '@watchtower/shared/schemas/workspace'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { useCallback, useContext, useEffect } from 'react'

import { updateWorkspaceDraftAtom } from '@/renderer/features/workspace/drafts/draft-atoms.js'
import { pinWindowAtom, resultErrorMessage, useRemote } from '@/renderer/platform/hooks/use-remote-query.js'

import { workspaceQueryKey, type WorkspaceRequest } from '../lib.js'
import { retainWorkspaceQuery } from '../workspace-atoms.js'
import {
  clearCoachNewChatDraftIfUnchangedAtom,
  clearConversationDraftIfUnchangedAtom,
  clearNewChatDraftIfUnchangedAtom,
  coachNewChatDraftAtom,
  ensureCoachProjectAtom,
  ensureScratchProjectAtom,
  newChatDraftAtom,
  newChatProjectSlot,
  newChatProjectsSlot,
  saveConversationComposerPreferenceAtom,
  updateNewChatDraftAtom,
} from './new-chat-atoms.js'
import { NEW_CHAT_DRAFT_MAX_LENGTH } from './new-chat-state.js'

export function useNewChatProjects(request: WorkspaceRequest<'workspace:listProjects'> | null) {
  const remote = useRemote(newChatProjectsSlot, request, undefined, workspaceQueryKey)
  const refresh = useAtomSet(newChatProjectsSlot.refreshAtom)
  return { remote, refresh: () => refresh(undefined) }
}

export function useNewChatProject(request: WorkspaceRequest<'workspace:getProject'> | null) {
  const registry = useContext(RegistryContext)
  const active = request !== null
  // Retained so workspace commands and the fallback poll refresh it like the other project reads.
  useEffect(() => {
    if (!active) return
    return retainWorkspaceQuery(registry, newChatProjectSlot)
  }, [registry, active])
  return useRemote(newChatProjectSlot, request, undefined, workspaceQueryKey)
}

function useNewChatCommand(atom: typeof ensureScratchProjectAtom) {
  const registry = useContext(RegistryContext)
  useEffect(() => pinWindowAtom(registry, atom), [registry, atom])
  const result = useAtomValue(atom)
  const execute = useAtomSet(atom, { mode: 'promise' })
  return {
    execute: () => execute(undefined),
    pending: result.waiting,
    data: Option.getOrNull(AsyncResult.value(result)),
    error: resultErrorMessage(result),
  }
}

export function useEnsureScratchProject() {
  return useNewChatCommand(ensureScratchProjectAtom)
}

export function useEnsureCoachProject() {
  return useNewChatCommand(ensureCoachProjectAtom)
}

/** The new-chat draft. The window entry hydrates the stored draft before the first render (`initializeRendererWindow`);
 *  the ephemeral Coach draft is never stored. */
export function useNewChatDraft(ephemeral = false) {
  const text = useAtomValue(ephemeral ? coachNewChatDraftAtom : newChatDraftAtom)
  const update = useAtomSet(ephemeral ? coachNewChatDraftAtom : updateNewChatDraftAtom)
  const clearDraft = useAtomSet(ephemeral ? clearCoachNewChatDraftIfUnchangedAtom : clearNewChatDraftIfUnchangedAtom)
  const saveConversationDraft = useAtomSet(updateWorkspaceDraftAtom)
  const clearConversationDraftIfUnchanged = useAtomSet(clearConversationDraftIfUnchangedAtom)
  const saveComposerPreference = useAtomSet(saveConversationComposerPreferenceAtom)

  const setDraft = useCallback((value: string) => update(value.slice(0, NEW_CHAT_DRAFT_MAX_LENGTH)), [update])
  const copyDraftToConversation = useCallback(
    (conversationId: ConversationId, value: string) => saveConversationDraft({ conversationId, text: value }),
    [saveConversationDraft],
  )
  const clearConversationDraft = useCallback(
    (conversationId: ConversationId, expectedText: string) =>
      clearConversationDraftIfUnchanged({ conversationId, expectedText }),
    [clearConversationDraftIfUnchanged],
  )
  const saveConversationPreference = useCallback(
    (
      conversationId: ConversationId,
      checkoutId: string | null,
      connectionId: string,
      modelId = '',
      modeId = '',
      accessMode?: AgentAccessMode,
      configValues?: Readonly<Record<string, string>>,
    ) =>
      saveComposerPreference({
        conversationId,
        checkoutId,
        connectionId,
        modelId,
        modeId,
        ...(ephemeral && configValues ? { configValues } : {}),
        ...(accessMode ? { accessMode } : {}),
      }),
    [ephemeral, saveComposerPreference],
  )
  return {
    draft: text,
    setDraft,
    clearDraft,
    copyDraftToConversation,
    clearConversationDraft,
    saveConversationPreference,
  }
}
