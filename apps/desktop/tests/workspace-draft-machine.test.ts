import { conversationIdSchema } from '@watchtower/shared/schemas/workspace'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import {
  dispatchWorkspaceDraftsAtom,
  hydrateWorkspaceDrafts,
  updateWorkspaceComposerPreferenceAtom,
  updateWorkspaceDraftAtom,
  workspaceComposerPreferencesAtom,
  workspaceDraftsAtom,
} from '@/renderer/features/workspace/drafts/draft-atoms.js'
import {
  emptyWorkspaceDraftState,
  transitionWorkspaceDrafts,
  WORKSPACE_DRAFT_RETENTION_MS,
  type WorkspaceDraftEvent,
  type WorkspaceDraftState,
} from '@/renderer/features/workspace/drafts/draft-machine.js'
import { dispatchWorkspaceDrafts } from '@/renderer/features/workspace/drafts/draft-storage.js'

const one = conversationIdSchema.make('conversation-1')
const two = conversationIdSchema.make('conversation-2')
const drafts = (entries: Record<string, [string, number]>) =>
  Object.fromEntries(Object.entries(entries).map(([id, [text, updatedAt]]) => [id, { text, updatedAt }]))
const state = (entries: Record<string, [string, number]>): WorkspaceDraftState => ({
  drafts: drafts(entries),
  preferences: {},
})
const hydrate = (storedDrafts: string | null, storedPreferences: string | null, now = 100): WorkspaceDraftEvent => ({
  type: 'hydrate',
  storedDrafts,
  storedPreferences,
  now,
})

function memoryStorage(values: Record<string, string> = {}) {
  const map = new Map(Object.entries(values))
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  }
}

describe('workspace draft machine', () => {
  it.each<{
    readonly name: string
    readonly from: WorkspaceDraftState
    readonly event: WorkspaceDraftEvent
    readonly state: WorkspaceDraftState
    readonly effects: unknown[]
  }>([
    {
      name: 'hydrate with nothing stored',
      from: emptyWorkspaceDraftState,
      event: hydrate(null, null),
      state: emptyWorkspaceDraftState,
      effects: [],
    },
    {
      name: 'hydrate restores valid drafts without writing',
      from: emptyWorkspaceDraftState,
      event: hydrate(JSON.stringify(drafts({ [one]: ['keep', 90] })), null),
      state: state({ [one]: ['keep', 90] }),
      effects: [],
    },
    {
      name: 'hydrate repairs drafts of the wrong shape to an empty record',
      from: emptyWorkspaceDraftState,
      event: hydrate(JSON.stringify({ [one]: { text: 1 } }), null),
      state: emptyWorkspaceDraftState,
      effects: [{ type: 'save-drafts', drafts: {}, reason: 'repair' }],
    },
    {
      name: 'hydrate writes back drafts it pruned for age',
      from: emptyWorkspaceDraftState,
      event: hydrate(
        JSON.stringify(drafts({ [one]: ['old', 1], [two]: ['new', WORKSPACE_DRAFT_RETENTION_MS] })),
        null,
        WORKSPACE_DRAFT_RETENTION_MS + 10,
      ),
      state: state({ [two]: ['new', WORKSPACE_DRAFT_RETENTION_MS] }),
      effects: [
        { type: 'save-drafts', drafts: drafts({ [two]: ['new', WORKSPACE_DRAFT_RETENTION_MS] }), reason: 'repair' },
      ],
    },
    {
      name: 'hydrate ignores malformed JSON without rewriting it',
      from: emptyWorkspaceDraftState,
      event: hydrate('{broken', '{broken'),
      state: emptyWorkspaceDraftState,
      effects: [],
    },
    {
      name: 'edit saves the Conversation draft',
      from: state({ [two]: ['other', 90] }),
      event: { type: 'edit', conversationId: one, text: 'typed', now: 100 },
      state: state({ [one]: ['typed', 100], [two]: ['other', 90] }),
      effects: [
        { type: 'save-drafts', drafts: drafts({ [one]: ['typed', 100], [two]: ['other', 90] }), reason: 'edit' },
      ],
    },
    {
      name: 'clearing the last draft removes the key',
      from: state({ [one]: ['typed', 90] }),
      event: { type: 'edit', conversationId: one, text: '', now: 100 },
      state: emptyWorkspaceDraftState,
      effects: [{ type: 'clear-drafts' }],
    },
    {
      name: 'an acknowledgement clears the draft it sent',
      from: state({ [one]: ['sent', 90] }),
      event: { type: 'clear-if-unchanged', conversationId: one, expectedText: 'sent', now: 100 },
      state: emptyWorkspaceDraftState,
      effects: [{ type: 'clear-drafts' }],
    },
    {
      name: 'an acknowledgement after newer typing keeps the new draft',
      from: state({ [one]: ['newer', 95] }),
      event: { type: 'clear-if-unchanged', conversationId: one, expectedText: 'sent', now: 100 },
      state: state({ [one]: ['newer', 95] }),
      effects: [],
    },
    {
      name: 'merge-preference keeps the fields it does not name',
      from: {
        drafts: {},
        preferences: { [one]: { checkoutId: 'checkout-1', connectionId: 'connection-1', updatedAt: 1 } },
      },
      event: { type: 'merge-preference', conversationId: one, preference: { modelId: 'model-2' }, now: 100 },
      state: {
        drafts: {},
        preferences: {
          [one]: { checkoutId: 'checkout-1', connectionId: 'connection-1', modelId: 'model-2', updatedAt: 100 },
        },
      },
      effects: [
        {
          type: 'save-preferences',
          preferences: {
            [one]: { checkoutId: 'checkout-1', connectionId: 'connection-1', modelId: 'model-2', updatedAt: 100 },
          },
          reason: 'edit',
        },
      ],
    },
    {
      name: 'set-preference replaces the stored preference',
      from: { drafts: {}, preferences: { [one]: { checkoutId: 'checkout-1', updatedAt: 1 } } },
      event: { type: 'set-preference', conversationId: one, preference: { modelId: 'model-2' }, now: 100 },
      state: { drafts: {}, preferences: { [one]: { modelId: 'model-2', updatedAt: 100 } } },
      effects: [
        { type: 'save-preferences', preferences: { [one]: { modelId: 'model-2', updatedAt: 100 } }, reason: 'edit' },
      ],
    },
  ])('$name', ({ from, event, state: expected, effects }) => {
    const transition = transitionWorkspaceDrafts(from, event)
    expect(transition.state).toEqual(expected)
    expect(transition.effects).toEqual(effects)
  })

  describe('driver', () => {
    const refusing = {
      getItem: () => null,
      setItem: () => {
        throw new Error('full')
      },
      removeItem: () => undefined,
    }

    it('keeps an edit in the window when storage refuses it', () => {
      expect(
        dispatchWorkspaceDrafts(refusing, emptyWorkspaceDraftState, {
          type: 'edit',
          conversationId: one,
          text: 'kept',
          now: 1,
        }).drafts,
      ).toEqual(drafts({ [one]: ['kept', 1] }))
    })

    it('drops a slice whose repair write fails during hydrate', () => {
      const event = hydrate(JSON.stringify(drafts({ [one]: ['old', 1] })), null, WORKSPACE_DRAFT_RETENTION_MS + 10)
      expect(dispatchWorkspaceDrafts(refusing, emptyWorkspaceDraftState, event)).toEqual(emptyWorkspaceDraftState)
    })

    it('hydrates once per registry so a later hydrate cannot overwrite edits', () => {
      const storage = memoryStorage()
      const registry = AtomRegistry.make()
      try {
        hydrateWorkspaceDrafts(registry, storage)
        registry.set(updateWorkspaceDraftAtom, { conversationId: one, text: 'typed after hydrate' })
        storage.map.clear()
        hydrateWorkspaceDrafts(registry, storage)
        expect(registry.get(workspaceDraftsAtom)[one]?.text).toBe('typed after hydrate')
      } finally {
        registry.dispose()
      }
    })

    it('writes drafts and merged preferences through the atoms', () => {
      const storage = memoryStorage()
      const registry = AtomRegistry.make()
      try {
        hydrateWorkspaceDrafts(registry, storage)
        registry.set(updateWorkspaceComposerPreferenceAtom, { conversationId: one, preference: { checkoutId: 'c-1' } })
        registry.set(updateWorkspaceComposerPreferenceAtom, { conversationId: one, preference: { modelId: 'm-1' } })
        registry.set(dispatchWorkspaceDraftsAtom, { type: 'edit', conversationId: one, text: 'draft', now: 100 })
        expect(registry.get(workspaceComposerPreferencesAtom)[one]).toMatchObject({ checkoutId: 'c-1', modelId: 'm-1' })
        expect(JSON.parse(storage.getItem('watchtower.workspace.composer-preferences.v1') ?? '{}')[one]).toMatchObject({
          checkoutId: 'c-1',
          modelId: 'm-1',
        })
        expect(JSON.parse(storage.getItem('watchtower.workspace.drafts.v1') ?? '{}')[one]?.text).toBe('draft')
      } finally {
        registry.dispose()
      }
    })
  })
})
