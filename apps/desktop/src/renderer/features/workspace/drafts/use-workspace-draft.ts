import { useAtomSet, useAtomValue } from '@effect/atom-react'
import { filePromptToken } from '@watchtower/shared/prompt-links'
import type { AgentAccessMode } from '@watchtower/shared/schemas/execution'
import type { ConversationId } from '@watchtower/shared/schemas/workspace'
import { useCallback } from 'react'

import { withReplyReference } from '../composer/composer-state.js'
import {
  updateWorkspaceComposerPreferenceAtom,
  updateWorkspaceDraftAtom,
  workspaceComposerPreferencesAtom,
  workspaceDraftsAtom,
} from './draft-atoms.js'

export function useWorkspaceDraft(conversationId: ConversationId) {
  const drafts = useAtomValue(workspaceDraftsAtom)
  const preferences = useAtomValue(workspaceComposerPreferencesAtom)
  const update = useAtomSet(updateWorkspaceDraftAtom)
  const updatePreference = useAtomSet(updateWorkspaceComposerPreferenceAtom)

  const setDraft = useCallback((text: string) => update({ conversationId, text }), [conversationId, update])
  const setPreferences = useCallback(
    (preference: {
      readonly checkoutId?: string
      readonly connectionId?: string
      readonly modelId?: string
      readonly modeId?: string
      readonly configValues?: Readonly<Record<string, string>>
      readonly accessMode?: AgentAccessMode
      readonly resumeNativeContext?: boolean
      readonly resumeSessionId?: string
    }) => updatePreference({ conversationId, preference }),
    [conversationId, updatePreference],
  )

  return {
    draft: drafts[conversationId]?.text ?? '',
    setDraft,
    preferences: preferences[conversationId] ?? null,
    setPreferences,
  }
}

/** Reads the composer's checkout choice before a Conversation has an Agent Run. */
export function useWorkspaceCheckoutPreference(conversationId: ConversationId | null): string | null {
  const preferences = useAtomValue(workspaceComposerPreferencesAtom)
  return conversationId ? (preferences[conversationId]?.checkoutId ?? null) : null
}

/** Appends a Markdown file reference to a Conversation's draft, for actions outside the composer. */
export function useDraftReference() {
  const drafts = useAtomValue(workspaceDraftsAtom)
  const update = useAtomSet(updateWorkspaceDraftAtom)
  return useCallback(
    (conversationId: ConversationId, path: string) => {
      const text = drafts[conversationId]?.text ?? ''
      const separator = text && !/\s$/.test(text) ? ' ' : ''
      update({ conversationId, text: `${text}${separator}${filePromptToken(path)}` })
    },
    [drafts, update],
  )
}

export function useDraftAppend() {
  const drafts = useAtomValue(workspaceDraftsAtom)
  const update = useAtomSet(updateWorkspaceDraftAtom)
  return useCallback(
    (conversationId: ConversationId, addition: string) => {
      const text = drafts[conversationId]?.text ?? ''
      update({ conversationId, text: `${text}${text ? '\n\n' : ''}${addition}` })
    },
    [drafts, update],
  )
}

/** Puts a reply chip at the start of a Conversation's draft, in place of any earlier reply, for actions outside the composer. */
export function useDraftReply() {
  const drafts = useAtomValue(workspaceDraftsAtom)
  const update = useAtomSet(updateWorkspaceDraftAtom)
  return useCallback(
    (conversationId: ConversationId, replyToken: string) =>
      update({ conversationId, text: withReplyReference(drafts[conversationId]?.text ?? '', replyToken) }),
    [drafts, update],
  )
}

/** Sets a Conversation's composer choices before it has a Run, as a forked chat starts with its source's agent. */
export function useComposerPreferenceSeed() {
  const updatePreference = useAtomSet(updateWorkspaceComposerPreferenceAtom)
  return useCallback(
    (
      conversationId: ConversationId,
      preference: {
        readonly checkoutId?: string
        readonly connectionId?: string
        readonly modelId?: string
        readonly modeId?: string
        readonly accessMode?: AgentAccessMode
      },
    ) => updatePreference({ conversationId, preference }),
    [updatePreference],
  )
}
