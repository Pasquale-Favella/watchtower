import { DEFAULT_DIRECTOR_SETTINGS, type DirectorSettings } from '@watchtower/shared/schemas/director'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  directorOverviewSlot,
  pendingSettingsAtom,
  savingSettingsAtom,
} from '../src/renderer/features/director/director-atoms.js'
import { changeDirectorSettings } from '../src/renderer/features/director/director-settings.js'

const server = vi.hoisted(() => ({
  saves: [] as Array<{ settings: DirectorSettings; settle: (failure?: Error) => void }>,
}))

vi.mock('../src/renderer/features/director/director-atoms.js', () => ({
  directorOverviewSlot: {
    resultAtom: Atom.keepAlive(Atom.make(AsyncResult.success({ settings: DEFAULT_DIRECTOR_SETTINGS }))),
    refreshAtom: Atom.keepAlive(Atom.make<undefined>(undefined)),
  },
  pendingSettingsAtom: Atom.keepAlive(Atom.make<DirectorSettings | null>(null)),
  savingSettingsAtom: Atom.keepAlive(Atom.make<Promise<boolean> | null>(null)),
  saveSettingsCommand: {
    run: (_registry: unknown, settings: DirectorSettings) =>
      new Promise<void>((resolve, reject) => {
        server.saves.push({ settings, settle: failure => (failure ? reject(failure) : resolve()) })
      }),
  },
}))

const idle = (idleMinutes: number) => (current: DirectorSettings) => ({ ...current, idleMinutes })

describe('Director settings', () => {
  beforeEach(() => {
    server.saves.length = 0
    // The toasts schedule on it.
    vi.stubGlobal('requestAnimationFrame', () => 0)
    vi.stubGlobal('cancelAnimationFrame', () => undefined)
  })

  it('saves one at a time, and only the newest of the changes made meanwhile', async () => {
    const registry = AtomRegistry.make()
    const first = changeDirectorSettings(registry, idle(5))
    const second = changeDirectorSettings(registry, idle(10))
    const third = changeDirectorSettings(registry, current => ({ ...current, instructions: 'Ask first.' }))
    expect(server.saves.map(save => save.settings.idleMinutes)).toEqual([5])
    server.saves[0]!.settle()
    await vi.waitFor(() => expect(server.saves).toHaveLength(2))
    expect(server.saves[1]!.settings).toMatchObject({ idleMinutes: 10, instructions: 'Ask first.' })
    server.saves[1]!.settle()
    expect(await Promise.all([first, second, third])).toEqual([true, true, true])
    expect(registry.get(pendingSettingsAtom)).toBeNull()
    expect(registry.get(savingSettingsAtom)).toBeNull()
  })

  it('reports a failed save and shows the stored settings again', async () => {
    const registry = AtomRegistry.make()
    const saved = changeDirectorSettings(registry, idle(5))
    server.saves[0]!.settle(new Error('Offline'))
    expect(await saved).toBe(false)
    expect(registry.get(pendingSettingsAtom)).toBeNull()
    expect(registry.get(directorOverviewSlot.resultAtom)).toMatchObject({
      value: { settings: DEFAULT_DIRECTOR_SETTINGS },
    })
    void changeDirectorSettings(registry, idle(10))
    expect(server.saves).toHaveLength(2)
  })
})
