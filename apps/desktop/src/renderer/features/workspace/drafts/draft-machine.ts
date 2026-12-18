import { agentAccessModeSchema, agentConfigValuesSchema } from '@watchtower/shared/schemas/execution'
import { WORKSPACE_PROMPT_MAX_LENGTH } from '@watchtower/shared/schemas/prompt-context'
import type { ConversationId } from '@watchtower/shared/schemas/workspace'
import * as Schema from 'effect/Schema'

/**
 * Conversation drafts and composer preferences as a pure state machine. Each transition returns the next state with
 * its storage writes as effects; the driver in `draft-storage.ts` performs them. A failed write during editing keeps
 * the value in this window; a failed repair write during `hydrate` drops that slice to empty, as reading always has.
 */

export const WORKSPACE_DRAFT_RETENTION_MS = 60 * 24 * 60 * 60 * 1000
export const WORKSPACE_DRAFT_MAX_CONVERSATIONS = 40
export const WORKSPACE_DRAFT_MAX_LENGTH = WORKSPACE_PROMPT_MAX_LENGTH

const draftSchema = Schema.Struct({ text: Schema.String, updatedAt: Schema.Number })
const draftsSchema = Schema.Record(Schema.String, draftSchema)
const composerPreferenceSchema = Schema.Struct({
  checkoutId: Schema.optional(Schema.String),
  connectionId: Schema.optional(Schema.String),
  modelId: Schema.optional(Schema.String),
  modeId: Schema.optional(Schema.String),
  configValues: Schema.optional(agentConfigValuesSchema),
  accessMode: Schema.optional(agentAccessModeSchema),
  resumeNativeContext: Schema.optional(Schema.Boolean),
  resumeSessionId: Schema.optional(Schema.String),
  updatedAt: Schema.Number,
})
const composerPreferencesSchema = Schema.Record(Schema.String, composerPreferenceSchema)

export type WorkspaceDraft = Schema.Schema.Type<typeof draftSchema>
export type WorkspaceDrafts = Readonly<Record<string, WorkspaceDraft>>
export type WorkspaceComposerPreference = Schema.Schema.Type<typeof composerPreferenceSchema>
export type WorkspaceComposerPreferences = Readonly<Record<string, WorkspaceComposerPreference>>

export interface WorkspaceDraftState {
  readonly drafts: WorkspaceDrafts
  readonly preferences: WorkspaceComposerPreferences
}

export const emptyWorkspaceDraftState: WorkspaceDraftState = { drafts: {}, preferences: {} }

export type WorkspaceDraftEvent =
  /** The raw stored values, or null when nothing is stored or it could not be read. */
  | {
      readonly type: 'hydrate'
      readonly storedDrafts: string | null
      readonly storedPreferences: string | null
      readonly now: number
    }
  | { readonly type: 'edit'; readonly conversationId: ConversationId; readonly text: string; readonly now: number }
  /** Clears a draft only while it still holds `expectedText`, so an acknowledgement never erases newer typing. */
  | {
      readonly type: 'clear-if-unchanged'
      readonly conversationId: ConversationId
      readonly expectedText: string
      readonly now: number
    }
  /** Replaces a Conversation's composer preference. */
  | {
      readonly type: 'set-preference'
      readonly conversationId: ConversationId
      readonly preference: Omit<WorkspaceComposerPreference, 'updatedAt'>
      readonly now: number
    }
  /** Merges fields into a Conversation's composer preference. */
  | {
      readonly type: 'merge-preference'
      readonly conversationId: ConversationId
      readonly preference: Omit<WorkspaceComposerPreference, 'updatedAt'>
      readonly now: number
    }

/** `repair` writes rewrite stored data that `hydrate` found invalid or over its limits. */
export type WorkspaceDraftWriteReason = 'edit' | 'repair'

export type WorkspaceDraftEffect =
  | { readonly type: 'save-drafts'; readonly drafts: WorkspaceDrafts; readonly reason: WorkspaceDraftWriteReason }
  | { readonly type: 'clear-drafts' }
  | {
      readonly type: 'save-preferences'
      readonly preferences: WorkspaceComposerPreferences
      readonly reason: WorkspaceDraftWriteReason
    }

export interface WorkspaceDraftTransition {
  readonly state: WorkspaceDraftState
  readonly effects: readonly WorkspaceDraftEffect[]
}

function newestFirst<A extends { readonly updatedAt: number }>(
  values: Readonly<Record<string, A>>,
  keep: (value: A) => boolean,
): Array<[string, A]> {
  return Object.entries(values)
    .filter(([, value]) => keep(value))
    .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
    .slice(0, WORKSPACE_DRAFT_MAX_CONVERSATIONS)
}

export function pruneWorkspaceDrafts(drafts: WorkspaceDrafts, now: number): Record<string, WorkspaceDraft> {
  return Object.fromEntries(
    newestFirst(drafts, draft => draft.text.length > 0 && now - draft.updatedAt <= WORKSPACE_DRAFT_RETENTION_MS).map(
      ([id, draft]) => [id, { ...draft, text: draft.text.slice(0, WORKSPACE_DRAFT_MAX_LENGTH) }],
    ),
  )
}

function prunePreferences(
  preferences: WorkspaceComposerPreferences,
  now: number,
): Record<string, WorkspaceComposerPreference> {
  return Object.fromEntries(
    newestFirst(preferences, preference => now - preference.updatedAt <= WORKSPACE_DRAFT_RETENTION_MS),
  )
}

/** Decodes one stored slice; invalid data is repaired to `{}` and pruned data is written back. */
function hydrateSlice<A, I>(
  stored: string | null,
  schema: Schema.Codec<Readonly<Record<string, A>>, I>,
  prune: (value: Readonly<Record<string, A>>) => Record<string, A>,
): { readonly value: Record<string, A>; readonly repair: Record<string, A> | null } {
  if (!stored) return { value: {}, repair: null }
  let parsed: unknown
  try {
    parsed = JSON.parse(stored)
  } catch {
    return { value: {}, repair: null }
  }
  const decoded = Schema.decodeUnknownOption(schema)(parsed)
  if (decoded._tag === 'None') return { value: {}, repair: {} }
  const pruned = prune(decoded.value)
  return {
    value: pruned,
    repair: Object.keys(pruned).length !== Object.keys(decoded.value).length ? pruned : null,
  }
}

function hydrate(event: Extract<WorkspaceDraftEvent, { readonly type: 'hydrate' }>): WorkspaceDraftTransition {
  const drafts = hydrateSlice(event.storedDrafts, draftsSchema, value => pruneWorkspaceDrafts(value, event.now))
  const preferences = hydrateSlice(event.storedPreferences, composerPreferencesSchema, value =>
    prunePreferences(value, event.now),
  )
  const effects: WorkspaceDraftEffect[] = []
  if (drafts.repair) effects.push({ type: 'save-drafts', drafts: drafts.repair, reason: 'repair' })
  if (preferences.repair) effects.push({ type: 'save-preferences', preferences: preferences.repair, reason: 'repair' })
  return { state: { drafts: drafts.value, preferences: preferences.value }, effects }
}

function saveDrafts(state: WorkspaceDraftState, drafts: WorkspaceDrafts, now: number): WorkspaceDraftTransition {
  const pruned = pruneWorkspaceDrafts(drafts, now)
  return {
    state: { ...state, drafts: pruned },
    effects: [
      Object.keys(pruned).length === 0
        ? { type: 'clear-drafts' }
        : { type: 'save-drafts', drafts: pruned, reason: 'edit' },
    ],
  }
}

function edit(state: WorkspaceDraftState, conversationId: ConversationId, text: string, now: number) {
  if (text.length === 0)
    return saveDrafts(
      state,
      Object.fromEntries(Object.entries(state.drafts).filter(([id]) => id !== conversationId)),
      now,
    )
  return saveDrafts(
    state,
    { ...state.drafts, [conversationId]: { text: text.slice(0, WORKSPACE_DRAFT_MAX_LENGTH), updatedAt: now } },
    now,
  )
}

function setPreference(
  state: WorkspaceDraftState,
  conversationId: ConversationId,
  preference: Omit<WorkspaceComposerPreference, 'updatedAt'>,
  now: number,
): WorkspaceDraftTransition {
  const preferences = prunePreferences(
    { ...state.preferences, [conversationId]: { ...preference, updatedAt: now } },
    now,
  )
  return { state: { ...state, preferences }, effects: [{ type: 'save-preferences', preferences, reason: 'edit' }] }
}

export function transitionWorkspaceDrafts(
  state: WorkspaceDraftState,
  event: WorkspaceDraftEvent,
): WorkspaceDraftTransition {
  switch (event.type) {
    case 'hydrate':
      return hydrate(event)
    case 'edit':
      return edit(state, event.conversationId, event.text, event.now)
    case 'clear-if-unchanged':
      return state.drafts[event.conversationId]?.text === event.expectedText
        ? edit(state, event.conversationId, '', event.now)
        : { state, effects: [] }
    case 'set-preference':
      return setPreference(state, event.conversationId, event.preference, event.now)
    case 'merge-preference':
      return setPreference(
        state,
        event.conversationId,
        { ...state.preferences[event.conversationId], ...event.preference },
        event.now,
      )
  }
}
