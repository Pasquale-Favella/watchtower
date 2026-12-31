import { DesignRpcError } from '@watchtower/shared/rpc/design'
import { type DesignLibrary, NO_TOKENS } from '@watchtower/shared/schemas/design-library'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import { Window } from 'happy-dom'

import { refsOfHtml } from '../src/renderer/features/design/library/component-contents.js'
import { updateScreens } from '../src/renderer/features/design/library/outdated-screens.js'
import { ApplicationClient } from '../src/renderer/platform/lib/application-rpc.js'

const window = new Window()
Object.assign(globalThis, { DOMParser: window.DOMParser, CSS: window.CSS, document: window.document })

const HTML: Readonly<Record<string, string>> = {
  'row:1': '<div></div>',
  'row:2': '<div><i data-component="new:1" data-component-part="new"></i></div>',
  'new:1': '<i>New</i>',
}
const library = {
  tokens: NO_TOKENS,
  components: [
    { id: 'row', revision: 2 },
    { id: 'new', revision: 1 },
  ],
} as unknown as DesignLibrary
const screens = ['one', 'two'].map(id => ({ designId: 'design', screen: { id, version: 1 } })) as never

/** A server whose screen `two` was written since the list was read. */
function run(isBroken = false) {
  const read: string[] = []
  const written: { readonly screenId: string; readonly baseVersion: number; readonly html: string }[] = []
  let done = 0
  const client = (method: string, payload: never): Effect.Effect<unknown, DesignRpcError> => {
    if (method === 'design:html') return Effect.succeed('<div data-component="row:1"></div>')
    if (method === 'design:read') return Effect.succeed({ screens: [{ id: 'two', version: 2 }] })
    if (method === 'design:component') {
      const { componentId, revision } = payload as { componentId: string; revision: number }
      const mark = `${componentId}:${revision}`
      read.push(mark)
      return Effect.succeed({ html: HTML[mark], css: `.${componentId} {}`, properties: [] })
    }
    const { operations } = payload as { operations: typeof written }
    const [operation] = operations
    if (isBroken) return Effect.fail(DesignRpcError.of('unavailable'))
    if (operation?.screenId === 'two' && operation.baseVersion === 1) return Effect.fail(DesignRpcError.of('conflict'))
    if (operation) written.push(operation)
    return Effect.succeed({})
  }
  return updateScreens(library, screens, () => (done += 1)).pipe(
    Effect.provideService(ApplicationClient, client as never),
    Effect.map(failed => ({ failed, read, written, done })),
  )
}

describe('updating the screens of a project', () => {
  it.effect('brings what the new revision holds, and writes again over a newer version', () =>
    Effect.gen(function* () {
      const { failed, read, written, done } = yield* run()
      expect(failed).toBe(0)
      expect(done).toBe(2)
      expect(written.map(({ screenId, baseVersion }) => [screenId, baseVersion]).sort()).toEqual([
        ['one', 1],
        ['two', 2],
      ])
      for (const { html } of written) {
        expect(refsOfHtml(html)).toMatchObject([{ componentId: 'row', revision: 2 }, { componentId: 'new' }])
        expect(html).toContain('data-sheet="new:1"')
      }
      expect([...new Set(read)].sort()).toEqual(['new:1', 'row:1', 'row:2'])
    }),
  )

  it.effect('counts the screens it could not write', () =>
    Effect.gen(function* () {
      expect(yield* run(true)).toMatchObject({ failed: 2, done: 2 })
    }),
  )
})
