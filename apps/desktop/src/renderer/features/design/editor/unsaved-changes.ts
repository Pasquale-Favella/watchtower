import { type DesignId, designScreenIdSchema } from '@watchtower/shared/schemas/design'
import * as Schema from 'effect/Schema'

import { readPersisted } from '@/renderer/platform/atoms/persisted.js'

import type { Unsaved } from './design-editor.js'
import { screenEditSchema } from './edits.js'

const unsavedSchema = Schema.Array(
  Schema.Tuple([
    designScreenIdSchema,
    Schema.Array(Schema.Struct({ label: Schema.String, edits: Schema.Array(screenEditSchema) })),
  ]),
)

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

/** Hands over what was kept, once. Nothing when another version of the app wrote it in a way this one cannot read. */
export function takeUnsaved(designId: DesignId): Unsaved {
  try {
    const unsaved = new Map(readPersisted(localStorage, storageKey(designId), unsavedSchema, []))
    localStorage.removeItem(storageKey(designId))
    return unsaved
  } catch {
    return new Map()
  }
}
