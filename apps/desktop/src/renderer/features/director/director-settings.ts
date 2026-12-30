import type { DirectorSettings } from '@watchtower/shared/schemas/director'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { remoteErrorOf } from '@/renderer/platform/hooks/use-remote-query.js'
import { reportOperation } from '@/renderer/platform/lib/error-toast.js'

import { directorOverviewSlot, pendingSettingsAtom, saveSettingsCommand, savingSettingsAtom } from './director-atoms.js'

function refreshed(registry: AtomRegistry.AtomRegistry): Promise<void> {
  return new Promise(resolve => {
    registry.set(directorOverviewSlot.refreshAtom, undefined)
    const stop = registry.subscribe(
      directorOverviewSlot.resultAtom,
      result => {
        if (result.waiting && !AsyncResult.isInitial(result)) return
        queueMicrotask(() => stop())
        resolve()
      },
      { immediate: true },
    )
  })
}

async function saveInOrder(registry: AtomRegistry.AtomRegistry): Promise<void> {
  registry.set(savingSettingsAtom, true)
  try {
    for (;;) {
      const next = registry.get(pendingSettingsAtom)
      if (!next) return
      await saveSettingsCommand.run(registry, next)
      if (registry.get(pendingSettingsAtom) !== next) continue
      await refreshed(registry)
      if (registry.get(pendingSettingsAtom) === next) registry.set(pendingSettingsAtom, null)
    }
  } catch (cause) {
    registry.set(pendingSettingsAtom, null)
    throw cause
  } finally {
    registry.set(savingSettingsAtom, false)
  }
}

/** Every save holds all the settings, so saves run one at a time and the newest value always lands last. */
export function changeDirectorSettings(
  registry: AtomRegistry.AtomRegistry,
  change: (current: DirectorSettings) => DirectorSettings,
): void {
  const overview = registry.get(directorOverviewSlot.resultAtom)
  const stored = AsyncResult.getOrElse(overview, () => null)
  const current = registry.get(pendingSettingsAtom) ?? stored?.settings
  if (!current) return
  registry.set(pendingSettingsAtom, change(current))
  if (registry.get(savingSettingsAtom)) return
  void reportOperation(
    'director:settings',
    "Couldn't save the Director settings",
    saveInOrder(registry),
    cause => remoteErrorOf(cause).message,
  )
}
