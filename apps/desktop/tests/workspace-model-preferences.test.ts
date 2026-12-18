import type { HarnessKind, HarnessSettingsView } from '@watchtower/shared/schemas/harness-settings'
import { describe, expect, it } from 'vitest'

import {
  agentSetupCopy,
  agentSetupState,
  agentTriggerFallbackLabel,
} from '@/renderer/features/workspace/model-picker/agent-setup-state.js'
import type { CatalogView, ModelChoice } from '@/renderer/features/workspace/model-picker/catalog.js'
import {
  connectionForInstance,
  connectionIdentity,
  connectionInstanceId,
} from '@/renderer/features/workspace/model-picker/connection-identity.js'
import { selectHarnessModelPreferences } from '@/renderer/features/workspace/model-picker/harness-preferences-hooks.js'
import {
  applyModelPreferences,
  groupFavoritesFirst,
  selectableModels,
  toggleFavoriteModel,
  withCustomModels,
  withModelPreferences,
} from '@/renderer/features/workspace/model-picker/model-preferences.js'

const live: readonly ModelChoice[] = [
  { id: 'a', label: 'Alpha', modes: [{ id: 'low', label: 'Low' }] },
  { id: 'b', label: 'Beta' },
  { id: 'c', label: 'Gamma' },
  { id: 'd', label: 'Delta' },
]
const none = { hidden: [], favorites: [], order: [] }

describe('applyModelPreferences', () => {
  it('keeps discovery order without preferences', () => {
    const result = applyModelPreferences({ models: live, preferences: none })
    expect(result.models.map(model => model.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(result.favorites).toEqual([])
  })

  it('drops hidden models', () => {
    const result = applyModelPreferences({ models: live, preferences: { ...none, hidden: ['b', 'd'] } })
    expect(result.models.map(model => model.id)).toEqual(['a', 'c'])
  })

  it('never hides a custom model', () => {
    const models = selectableModels(live, [{ slug: 'mine' }])
    const result = applyModelPreferences({ models, preferences: { ...none, hidden: ['mine'] } })
    expect(result.models.map(model => model.id)).toContain('mine')
  })

  it('keeps a hidden model that is the current selection and flags it', () => {
    const result = applyModelPreferences({
      models: live,
      preferences: { ...none, hidden: ['b'] },
      keepVisibleId: 'b',
    })
    expect(result.models.find(model => model.id === 'b')).toMatchObject({ isHidden: true })
    expect(result.models.find(model => model.id === 'a')?.isHidden).toBeUndefined()
  })

  it('sorts by the user order, then discovery order', () => {
    const result = applyModelPreferences({ models: live, preferences: { ...none, order: ['d', 'b', 'missing'] } })
    expect(result.models.map(model => model.id)).toEqual(['d', 'b', 'a', 'c'])
  })

  it('marks favourites and exposes them in list order', () => {
    const result = applyModelPreferences({
      models: live,
      preferences: { ...none, favorites: ['c', 'a'], order: ['c'] },
    })
    expect(result.favorites.map(model => model.id)).toEqual(['c', 'a'])
    expect(result.models.find(model => model.id === 'b')?.isFavorite).toBeUndefined()
  })

  it('does not mutate its inputs', () => {
    const snapshot = JSON.stringify(live)
    applyModelPreferences({ models: live, preferences: { hidden: ['a'], favorites: ['b'], order: ['d'] } })
    expect(JSON.stringify(live)).toBe(snapshot)
  })
})

describe('selectableModels', () => {
  it('appends custom models labelled by name or slug without capabilities', () => {
    const merged = selectableModels(live, [{ slug: 'x-1', name: 'My X' }, { slug: 'x-2' }])
    expect(merged.slice(-2)).toEqual([
      { id: 'x-1', label: 'My X', isCustom: true },
      { id: 'x-2', label: 'x-2', isCustom: true },
    ])
    expect(merged[4]?.modes).toBeUndefined()
  })

  it('lets live discovery win over a custom slug it already lists', () => {
    const merged = selectableModels(live, [{ slug: 'a', name: 'Override' }])
    expect(merged).toHaveLength(live.length)
    expect(merged[0]).toEqual(live[0])
  })

  it('drops repeated live ids', () => {
    expect(selectableModels([...live, ...live.slice(0, 1)], [])).toHaveLength(live.length)
  })
})

describe('catalog views', () => {
  const custom = [{ slug: 'mine' }]

  it('merges custom models into a listed catalog and keeps hidden ones selectable', () => {
    const view = withCustomModels({ kind: 'listed', models: live }, custom)
    expect(view.kind === 'listed' && view.models.map(model => model.id)).toEqual(['a', 'b', 'c', 'd', 'mine'])
  })

  it('does not make an empty session catalog look exhaustive', () => {
    const view: CatalogView = { kind: 'session', models: [] }
    expect(withCustomModels(view, custom)).toBe(view)
  })

  it('leaves loading and failed catalogs alone', () => {
    const loading: CatalogView = { kind: 'loading' }
    expect(withCustomModels(loading, custom)).toBe(loading)
    expect(withModelPreferences({ kind: 'failed' }, { ...none, customModels: custom }, '')).toEqual({ kind: 'failed' })
  })

  it('shows the preferred list with custom models, without hidden ones', () => {
    const view = withModelPreferences(
      { kind: 'listed', models: live },
      { hidden: ['a'], favorites: ['mine'], order: [], customModels: custom },
      '',
    )
    expect(view.kind === 'listed' && view.models.map(model => model.id)).toEqual(['b', 'c', 'd', 'mine'])
  })

  it('keeps the session kind', () => {
    const view = withModelPreferences({ kind: 'session', models: live }, { ...none, customModels: [] }, '')
    expect(view.kind).toBe('session')
  })
})

describe('favourites', () => {
  it('groups favourites first and keeps each group in order', () => {
    const rows = [{ id: 'a' }, { id: 'b', isFavorite: true }, { id: 'c' }, { id: 'd', isFavorite: true }]
    expect(groupFavoritesFirst(rows).map(row => row.id)).toEqual(['b', 'd', 'a', 'c'])
  })

  it('toggles a favourite on and off while carrying the other lists', () => {
    const base = { hidden: ['h'], favorites: ['a'], order: ['o'] }
    expect(toggleFavoriteModel(base, 'b')).toEqual({ hidden: ['h'], favorites: ['a', 'b'], order: ['o'] })
    expect(toggleFavoriteModel(base, 'a')).toEqual({ hidden: ['h'], favorites: [], order: ['o'] })
  })
})

describe('agent setup state', () => {
  const settings = (enabled: Record<string, boolean>): HarnessSettingsView => ({
    automaticUpdateChecks: true,
    encryptionAvailable: true,
    instances: Object.fromEntries(
      Object.entries(enabled).map(([kind, value]) => [kind, { driver: kind as HarnessKind, enabled: value }]),
    ),
  })

  it('asks to choose when agents exist', () => {
    expect(agentSetupState({ connectionCount: 2, settings: null })).toEqual({ kind: 'choose' })
  })

  it('reports nothing detected when none is installed and none is disabled', () => {
    expect(agentSetupState({ connectionCount: 0, settings: null })).toEqual({ kind: 'none-detected' })
    expect(agentSetupState({ connectionCount: 0, settings: settings({ claude: true }) })).toEqual({
      kind: 'none-detected',
    })
  })

  it('reports all disabled when agents were turned off in Settings', () => {
    const state = agentSetupState({ connectionCount: 0, settings: settings({ claude: false, codex: false, pi: true }) })
    expect(state).toEqual({ kind: 'all-disabled', disabled: ['claude', 'codex'] })
  })

  it('reports an unavailable agent before anything else', () => {
    expect(agentSetupState({ connectionCount: 3, settings: null, selectionUnavailable: true, locked: true })).toEqual({
      kind: 'agent-unavailable',
      locked: true,
    })
  })

  it('offers the Providers settings only where turning an agent on can help', () => {
    expect(agentSetupCopy({ kind: 'all-disabled', disabled: ['claude'] }).settingsAction).not.toBeNull()
    expect(agentSetupCopy({ kind: 'agent-unavailable', locked: false }).settingsAction).not.toBeNull()
    expect(agentSetupCopy({ kind: 'none-detected' }).settingsAction).toBeNull()
    expect(agentSetupCopy({ kind: 'choose' }).settingsAction).toBeNull()
  })

  it('tells a locked chat to start a new one', () => {
    expect(agentSetupCopy({ kind: 'agent-unavailable', locked: true }).body).toContain('Start a new chat')
    expect(agentSetupCopy({ kind: 'agent-unavailable', locked: false }).body).not.toContain('Start a new chat')
  })

  it('labels the trigger per state', () => {
    expect(agentTriggerFallbackLabel({ kind: 'none-detected' })).toBe('No agent detected')
    expect(agentTriggerFallbackLabel({ kind: 'all-disabled', disabled: ['claude'] })).toBe('No agent enabled')
    expect(agentTriggerFallbackLabel({ kind: 'agent-unavailable', locked: true })).toBe('Agent unavailable')
    expect(agentTriggerFallbackLabel({ kind: 'choose' })).toBe('Choose an agent')
  })
})

describe('connectionIdentity', () => {
  const connection = { label: 'Claude Code', harnessKind: 'claude' }

  it('uses the detected label without settings', () => {
    expect(connectionIdentity(null, connection)).toEqual({ label: 'Claude Code', accentColor: null })
  })

  it('uses the display name and accent chosen for the Harness kind', () => {
    const settings: HarnessSettingsView = {
      automaticUpdateChecks: true,
      encryptionAvailable: true,
      instances: { claude: { driver: 'claude', displayName: 'Work Claude', accentColor: '#112233' } },
    }
    expect(connectionIdentity(settings, connection)).toEqual({ label: 'Work Claude', accentColor: '#112233' })
    expect(connectionIdentity(settings, { label: 'Codex', harnessKind: 'codex' })).toEqual({
      label: 'Codex',
      accentColor: null,
    })
  })

  describe('with an extra instance of the same driver', () => {
    const settings: HarnessSettingsView = {
      automaticUpdateChecks: true,
      encryptionAvailable: true,
      instances: {
        claude: { driver: 'claude', displayName: 'Personal', accentColor: '#112233' },
        claude_work: {
          driver: 'claude',
          displayName: 'Work Claude',
          accentColor: '#445566',
          config: { favoriteModels: ['opus'], hiddenModels: ['haiku'] },
        },
      },
    }
    const work = { label: 'Claude Code', harnessKind: 'claude', instanceId: 'claude_work' }
    const personal = { label: 'Claude Code', harnessKind: 'claude', instanceId: 'claude' }

    it('names a connection after its own instance, not the one of its kind', () => {
      expect(connectionIdentity(settings, work)).toEqual({ label: 'Work Claude', accentColor: '#445566' })
      expect(connectionIdentity(settings, personal)).toEqual({ label: 'Personal', accentColor: '#112233' })
    })

    it('falls back to the detected label while the extra instance is not in the view', () => {
      expect(connectionIdentity(null, work)).toEqual({ label: 'Claude Code', accentColor: null })
    })

    it('resolves an instance id, defaulting to the kind', () => {
      expect(connectionInstanceId(work)).toBe('claude_work')
      expect(connectionInstanceId({ harnessKind: 'codex' })).toBe('codex')
    })

    it('finds the connection that runs an instance', () => {
      const connections = [{ harnessKind: 'claude' }, { harnessKind: 'claude', instanceId: 'claude_work' }]
      expect(connectionForInstance(connections, 'claude_work')).toBe(connections[1])
      expect(connectionForInstance(connections, 'claude')).toBe(connections[0])
      expect(connectionForInstance(connections, 'claude_other')).toBeNull()
      expect(connectionForInstance(null, 'claude')).toBeNull()
    })

    it('reads model preferences of the extra instance, not of its kind', () => {
      expect(selectHarnessModelPreferences(settings, connectionInstanceId(work))).toMatchObject({
        favorites: ['opus'],
        hidden: ['haiku'],
      })
      expect(selectHarnessModelPreferences(settings, connectionInstanceId(personal)).favorites).toEqual([])
    })
  })
})
