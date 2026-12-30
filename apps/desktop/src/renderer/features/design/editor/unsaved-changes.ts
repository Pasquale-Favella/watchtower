import type { DesignId, DesignScreenId } from '@watchtower/shared/schemas/design'

import type { Unsaved } from './design-editor.js'

const storageKey = (designId: DesignId): string => `watchtower.design.unsaved.v1:${designId}`

/** Keeps what a closing window could not save until the design opens again. */
export function keepUnsaved(designId: DesignId, unsaved: Unsaved): void {
  try {
    if (unsaved.size === 0) localStorage.removeItem(storageKey(designId))
    else localStorage.setItem(storageKey(designId), JSON.stringify([...unsaved]))
  } catch {
    // The save under way may still arrive when the storage is full.
  }
}

/** Written only by this app, so it is trusted to have the right shape once it parses. */
export function takeUnsaved(designId: DesignId): Unsaved {
  try {
    const stored = localStorage.getItem(storageKey(designId))
    localStorage.removeItem(storageKey(designId))
    return new Map(stored === null ? [] : (JSON.parse(stored) as [DesignScreenId, []][]))
  } catch {
    return new Map()
  }
}
