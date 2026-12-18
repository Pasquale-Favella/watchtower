import { AtomRegistry } from 'effect/reactivity'
import { describe, expect, it } from 'vitest'

import {
  hydratePreferences,
  preferencesAtom,
  updatePreferences,
} from '../src/renderer/platform/atoms/preferences-atoms.js'
import {
  defaultPreferences,
  type Preferences,
  PREFERENCES_STORAGE_KEY,
  type PreferenceStorage,
} from '../src/renderer/platform/lib/preferences.js'

class MemoryStorage implements PreferenceStorage {
  value: string | null = null
  writes: Array<{ key: string; value: string }> = []
  listener: ((value: string | null) => void) | undefined

  getItem(): string | null {
    return this.value
  }

  setItem(key: string, value: string): void {
    this.value = value
    this.writes.push({ key, value })
  }

  subscribe(listener: (value: string | null) => void): () => void {
    this.listener = listener
    return () => {
      this.listener = undefined
    }
  }

  emit(value: string | null): void {
    this.listener?.(value)
  }
}

const profile = (state: Partial<Preferences>) => JSON.stringify({ state, version: 0 })

describe('browser preferences', () => {
  it('hydrates a complete profile written by Zustand persist', () => {
    const storage = new MemoryStorage()
    const value = { ...defaultPreferences, theme: 'dark' as const, workspaceOnboarded: true }
    storage.value = profile(value)
    const registry = AtomRegistry.make()

    const unsubscribe = hydratePreferences(registry, storage)
    expect(registry.get(preferencesAtom)).toEqual(value)
    unsubscribe()
  })

  it('fills missing fields from current defaults in an older profile', () => {
    const storage = new MemoryStorage()
    storage.value = profile({ theme: 'light', workspaceOnboarded: true })
    const registry = AtomRegistry.make()

    hydratePreferences(registry, storage)
    expect(registry.get(preferencesAtom)).toEqual({ ...defaultPreferences, theme: 'light', workspaceOnboarded: true })
  })

  it('reads the retired single-tour onboarded flag as the Analytics tour and drops it on the next write', () => {
    const storage = new MemoryStorage()
    storage.value = JSON.stringify({ state: { theme: 'dark', onboarded: true }, version: 0 })
    const registry = AtomRegistry.make()

    hydratePreferences(registry, storage)
    expect(registry.get(preferencesAtom)).toEqual({ ...defaultPreferences, theme: 'dark', analyticsOnboarded: true })

    updatePreferences(registry, storage, { workspaceOnboarded: true })
    const written = JSON.parse(storage.value ?? '{}') as { state: Record<string, unknown> }
    expect(written.state).not.toHaveProperty('onboarded')
    expect(written.state).toMatchObject({ analyticsOnboarded: true, workspaceOnboarded: true })
  })

  it('decodes a profile that still carries the retired allowHarnessApiKeyEnv key and drops it on the next write', () => {
    const storage = new MemoryStorage()
    storage.value = JSON.stringify({ state: { theme: 'dark', allowHarnessApiKeyEnv: true }, version: 0 })
    const registry = AtomRegistry.make()

    hydratePreferences(registry, storage)
    expect(registry.get(preferencesAtom)).toEqual({ ...defaultPreferences, theme: 'dark' })

    updatePreferences(registry, storage, { workspaceOnboarded: true })
    expect(JSON.parse(storage.value)).toEqual({
      state: { ...defaultPreferences, theme: 'dark', workspaceOnboarded: true },
      version: 0,
    })
  })

  it('defaults the appearance fields for profiles written before they existed, and round-trips them', () => {
    const storage = new MemoryStorage()
    storage.value = profile({ theme: 'dark' })
    const registry = AtomRegistry.make()

    hydratePreferences(registry, storage)
    expect(registry.get(preferencesAtom)).toMatchObject({ theme: 'dark', accent: 'teal', reduceMotion: false })

    updatePreferences(registry, storage, { accent: 'violet', reduceMotion: true })
    expect(JSON.parse(storage.value).state).toMatchObject({ theme: 'dark', accent: 'violet', reduceMotion: true })
  })

  it('rejects an unknown accent colour', () => {
    const registry = AtomRegistry.make()
    const storage = new MemoryStorage()
    updatePreferences(registry, storage, { accent: 'neon' as Preferences['accent'] })

    expect(registry.get(preferencesAtom).accent).toBe('teal')
    expect(storage.writes).toEqual([])
  })

  it('accepts every persisted OverviewPeriod, including month', () => {
    const storage = new MemoryStorage()
    storage.value = profile({ defaultPeriod: 'month' })
    const registry = AtomRegistry.make()

    hydratePreferences(registry, storage)
    expect(registry.get(preferencesAtom).defaultPeriod).toBe('month')
  })

  it('uses defaults for missing, corrupt, or invalid storage values', () => {
    const registry = AtomRegistry.make()
    const storage = new MemoryStorage()
    hydratePreferences(registry, storage)
    expect(registry.get(preferencesAtom)).toEqual(defaultPreferences)

    storage.value = '{'
    hydratePreferences(registry, storage)
    expect(registry.get(preferencesAtom)).toEqual(defaultPreferences)

    storage.value = profile({ theme: 'neon' as Preferences['theme'] })
    hydratePreferences(registry, storage)
    expect(registry.get(preferencesAtom)).toEqual(defaultPreferences)
  })

  it('treats unavailable storage as an in-memory default', () => {
    const unavailable: PreferenceStorage = {
      getItem: () => {
        throw new Error('storage disabled')
      },
      setItem: () => {
        throw new Error('storage disabled')
      },
      subscribe: () => {
        throw new Error('storage disabled')
      },
    }
    const registry = AtomRegistry.make()

    expect(() => hydratePreferences(registry, unavailable)).not.toThrow()
    updatePreferences(registry, unavailable, { theme: 'dark' })
    expect(registry.get(preferencesAtom).theme).toBe('dark')
  })

  it('persists exactly the preference fields in the existing version zero envelope', () => {
    const registry = AtomRegistry.make()
    const storage = new MemoryStorage()
    updatePreferences(registry, storage, { theme: 'dark', workspaceOnboarded: true })

    expect(storage.writes).toEqual([
      {
        key: PREFERENCES_STORAGE_KEY,
        value: JSON.stringify({
          state: { ...defaultPreferences, theme: 'dark', workspaceOnboarded: true },
          version: 0,
        }),
      },
    ])
  })

  it('applies external changes without writing them back to storage', () => {
    const storage = new MemoryStorage()
    const registry = AtomRegistry.make()
    const unsubscribe = hydratePreferences(registry, storage)
    storage.writes.length = 0

    storage.emit(profile({ theme: 'dark', defaultPeriod: 'week' }))
    expect(registry.get(preferencesAtom)).toEqual({ ...defaultPreferences, theme: 'dark', defaultPeriod: 'week' })
    expect(storage.writes).toEqual([])
    unsubscribe()
  })

  it('keeps values isolated between registries', () => {
    const first = AtomRegistry.make()
    const second = AtomRegistry.make()
    const firstStorage = new MemoryStorage()
    const secondStorage = new MemoryStorage()
    firstStorage.value = profile({ theme: 'dark' })
    secondStorage.value = profile({ theme: 'light' })

    hydratePreferences(first, firstStorage)
    hydratePreferences(second, secondStorage)
    expect(first.get(preferencesAtom).theme).toBe('dark')
    expect(second.get(preferencesAtom).theme).toBe('light')

    updatePreferences(first, firstStorage, { theme: 'system' })
    expect(first.get(preferencesAtom).theme).toBe('system')
    expect(second.get(preferencesAtom).theme).toBe('light')
  })

  it('ignores malformed external updates and can follow storage clearing', () => {
    const storage = new MemoryStorage()
    const registry = AtomRegistry.make()
    const unsubscribe = hydratePreferences(registry, storage)
    updatePreferences(registry, storage, { theme: 'dark' })

    storage.emit('{broken')
    expect(registry.get(preferencesAtom).theme).toBe('dark')
    storage.emit(null)
    expect(registry.get(preferencesAtom)).toEqual(defaultPreferences)
    unsubscribe()
  })
})
