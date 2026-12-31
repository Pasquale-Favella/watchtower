import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Unsaved } from '../src/renderer/features/design/editor/design-editor.js'
import { keepUnsaved, takeUnsaved } from '../src/renderer/features/design/editor/unsaved-changes.js'

const designId = 'd-1' as never
const unsaved: Unsaved = new Map([
  [
    's-1' as never,
    [
      {
        label: 'Moved a layer',
        edits: [
          { _tag: 'move', key: 'a', at: { parentKey: null, beforeKey: 'b', gap: 2 } },
          { _tag: 'setStyle', key: 'a', styles: { color: 'blue', top: null } },
        ],
      },
    ],
  ],
])

describe('unsaved changes', () => {
  const items = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  })
  afterEach(() => items.clear())

  it('hands over what was kept, once', () => {
    keepUnsaved(designId, unsaved)
    expect(takeUnsaved(designId)).toEqual(unsaved)
    expect(takeUnsaved(designId).size).toBe(0)
  })

  it('leaves out what it cannot read', () => {
    keepUnsaved(designId, unsaved)
    for (const [key, value] of items) items.set(key, value.replace('setStyle', 'paint'))
    expect(takeUnsaved(designId).size).toBe(0)
  })
})
