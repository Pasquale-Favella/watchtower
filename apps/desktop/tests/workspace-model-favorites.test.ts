import type { HarnessSettingsView } from '@watchtower/shared/schemas/harness-settings'
import type { WorkspaceConnection } from '@watchtower/shared/schemas/workspace-connections'
import { describe, expect, it } from 'vitest'

import type { CatalogView, ModelChoice } from '@/renderer/features/workspace/model-picker/catalog.js'
import {
  type CatalogReading,
  favoriteCommitMode,
  favoriteKey,
  favoriteModels,
  favoritesPending,
  hasFavoriteModels,
  searchFavoriteModels,
} from '@/renderer/features/workspace/model-picker/favorites.js'

function connection(connectionId: string, harnessKind: string, instanceId?: string): WorkspaceConnection {
  return { connectionId, harnessKind, label: harnessKind, ...(instanceId ? { instanceId } : {}) } as WorkspaceConnection
}

const claude = connection('c1', 'claude')
const codex = connection('c2', 'codex')
const claudeWork = connection('c3', 'claude', 'claude_work')

const claudeModels: readonly ModelChoice[] = [
  { id: 'opus', label: 'Opus', modes: [{ id: 'high', label: 'High' }] },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'haiku', label: 'Haiku' },
]
const codexModels: readonly ModelChoice[] = [
  { id: 'gpt', label: 'GPT', modes: [{ id: 'low', label: 'Low' }] },
  { id: 'mini', label: 'Mini' },
]

function settings(
  instances: Record<string, { driver: string; favorites?: string[]; hidden?: string[]; displayName?: string }>,
): HarnessSettingsView {
  return {
    automaticUpdateChecks: true,
    encryptionAvailable: true,
    instances: Object.fromEntries(
      Object.entries(instances).map(([id, entry]) => [
        id,
        {
          driver: entry.driver,
          ...(entry.displayName ? { displayName: entry.displayName } : {}),
          config: { favoriteModels: entry.favorites ?? [], hiddenModels: entry.hidden ?? [] },
        },
      ]),
    ),
  } as unknown as HarnessSettingsView
}

const listed = (models: readonly ModelChoice[]): CatalogReading => ({
  view: { kind: 'listed', models },
  connectionEffort: null,
})
const readings: Record<string, CatalogReading | undefined> = {
  c1: listed(claudeModels),
  c2: listed(codexModels),
  c3: listed(claudeModels),
}
const readingOf = (connectionId: string) => readings[connectionId]

describe('favoriteModels', () => {
  const view = settings({
    claude: { driver: 'claude', favorites: ['sonnet', 'opus'] },
    codex: { driver: 'codex', favorites: ['mini'] },
  })

  it('lists the favourites of every connection in rail order, then in model order', () => {
    const entries = favoriteModels({ connections: [claude, codex], settings: view, readingOf })
    expect(entries.map(entry => [entry.connection.connectionId, entry.model.id])).toEqual([
      ['c1', 'opus'],
      ['c1', 'sonnet'],
      ['c2', 'mini'],
    ])
    expect(entries[0]).toMatchObject({ key: favoriteKey('claude', 'opus'), instanceId: 'claude' })
  })

  it('keeps each Harness Instance of one driver apart', () => {
    const both = settings({
      claude: { driver: 'claude', favorites: ['haiku'] },
      claude_work: { driver: 'claude', favorites: ['opus'], displayName: 'Work Claude' },
    })
    const entries = favoriteModels({ connections: [claude, claudeWork], settings: both, readingOf })
    expect(entries.map(entry => [entry.instanceId, entry.model.id, entry.identity.label])).toEqual([
      ['claude', 'haiku', 'claude'],
      ['claude_work', 'opus', 'Work Claude'],
    ])
  })

  it('leaves out hidden models and favourites the connection no longer lists', () => {
    const stale = settings({ claude: { driver: 'claude', favorites: ['opus', 'gone', 'sonnet'], hidden: ['sonnet'] } })
    const entries = favoriteModels({ connections: [claude], settings: stale, readingOf })
    expect(entries.map(entry => entry.model.id)).toEqual(['opus'])
  })

  it('lists a starred custom model', () => {
    const withCustom = settings({ claude: { driver: 'claude', favorites: ['mine'] } })
    ;(withCustom.instances.claude as { config: Record<string, unknown> }).config.customModels = [{ slug: 'mine' }]
    const entries = favoriteModels({ connections: [claude], settings: withCustom, readingOf })
    expect(entries.map(entry => entry.model)).toMatchObject([{ id: 'mine', isCustom: true }])
  })

  it('skips connections without a readable catalog', () => {
    const entries = favoriteModels({
      connections: [claude, codex],
      settings: view,
      readingOf: id => (id === 'c1' ? undefined : { view: { kind: 'failed' } as CatalogView, connectionEffort: null }),
    })
    expect(entries).toEqual([])
  })

  it('shows only the locked connection in a locked Conversation', () => {
    const entries = favoriteModels({
      connections: [claude, codex],
      settings: view,
      readingOf,
      lockedConnectionId: 'c2',
    })
    expect(entries.map(entry => entry.model.id)).toEqual(['mini'])
  })

  it('is empty without settings or favourites', () => {
    expect(favoriteModels({ connections: [claude], settings: null, readingOf })).toEqual([])
    expect(
      favoriteModels({ connections: [claude], settings: settings({ claude: { driver: 'claude' } }), readingOf }),
    ).toEqual([])
  })
})

describe('hasFavoriteModels', () => {
  const view = settings({ claude: { driver: 'claude' }, codex: { driver: 'codex', favorites: ['mini'] } })

  it('is true when any connection has a star, judged from the preferences alone', () => {
    expect(hasFavoriteModels({ connections: [claude, codex], settings: view })).toBe(true)
    expect(hasFavoriteModels({ connections: [claude], settings: view })).toBe(false)
    expect(hasFavoriteModels({ connections: [claude, codex], settings: null })).toBe(false)
  })

  it('looks only at the locked connection', () => {
    expect(hasFavoriteModels({ connections: [claude, codex], settings: view, lockedConnectionId: 'c1' })).toBe(false)
    expect(hasFavoriteModels({ connections: [claude, codex], settings: view, lockedConnectionId: 'c2' })).toBe(true)
  })
})

describe('favoritesPending', () => {
  const view = settings({ claude: { driver: 'claude', favorites: ['opus'] }, codex: { driver: 'codex' } })

  it('waits while a connection with favourites is loading', () => {
    const loading = (id: string) =>
      id === 'c1' ? { view: { kind: 'loading' } as CatalogView, connectionEffort: null } : readings[id]
    expect(favoritesPending({ connections: [claude, codex], settings: view, readingOf: loading })).toBe(true)
    expect(favoritesPending({ connections: [claude, codex], settings: view, readingOf })).toBe(false)
  })

  it('does not wait for a connection without favourites', () => {
    const loading = () => ({ view: { kind: 'loading' } as CatalogView, connectionEffort: null })
    expect(favoritesPending({ connections: [codex], settings: view, readingOf: loading })).toBe(false)
  })
})

describe('searchFavoriteModels', () => {
  const view = settings({
    claude: { driver: 'claude', favorites: ['opus', 'sonnet'] },
    codex: { driver: 'codex', favorites: ['gpt'] },
  })
  const entries = favoriteModels({ connections: [claude, codex], settings: view, readingOf })

  it('keeps every favourite for a blank query', () => {
    expect(searchFavoriteModels(entries, '  ')).toHaveLength(3)
  })

  it('matches the model name or the agent name', () => {
    expect(searchFavoriteModels(entries, 'son').map(entry => entry.model.id)).toEqual(['sonnet'])
    expect(searchFavoriteModels(entries, 'codex').map(entry => entry.model.id)).toEqual(['gpt'])
    expect(searchFavoriteModels(entries, 'claude opus').map(entry => entry.model.id)).toEqual(['opus'])
    expect(searchFavoriteModels(entries, 'nothing')).toEqual([])
  })
})

describe('favoriteCommitMode', () => {
  const view = settings({
    claude: { driver: 'claude', favorites: ['opus'] },
    codex: { driver: 'codex', favorites: ['gpt'] },
  })
  const [opus, gpt] = favoriteModels({
    connections: [claude, codex],
    settings: view,
    readingOf: id =>
      id === 'c1'
        ? listed(claudeModels)
        : { view: { kind: 'listed', models: codexModels }, connectionEffort: [{ id: 'max', label: 'Max' }] },
  })
  if (!opus || !gpt) throw new Error('fixture')

  it('resets the effort for the active connection', () => {
    expect(
      favoriteCommitMode({ favorite: opus, activeConnectionId: 'c1', remembered: { modelId: 'opus', modeId: 'high' } }),
    ).toBe('')
  })

  it('keeps the remembered effort of another connection when the model offers it', () => {
    expect(
      favoriteCommitMode({ favorite: gpt, activeConnectionId: 'c1', remembered: { modelId: 'gpt', modeId: 'low' } }),
    ).toBe('low')
  })

  it('drops a remembered effort the model does not offer, and starts blank without one', () => {
    expect(
      favoriteCommitMode({ favorite: gpt, activeConnectionId: 'c1', remembered: { modelId: 'gpt', modeId: 'max' } }),
    ).toBe('')
    expect(favoriteCommitMode({ favorite: gpt, activeConnectionId: 'c1', remembered: undefined })).toBe('')
  })
})
