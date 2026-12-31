import type { DesignLibrary, DesignTokenSet } from '@watchtower/shared/schemas/design-library'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const server = vi.hoisted(() => ({ tokens: { themes: ['light'], tokens: [], fonts: [] } as DesignTokenSet }))

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { dismiss: vi.fn(), error: vi.fn(), info: vi.fn() }) }))

vi.mock('../src/renderer/features/design/design-atoms.js', async importOriginal => {
  const Effect = await import('effect/Effect')
  const Atom = await import('effect/reactivity/Atom')
  const write = ({ change }: { readonly change: (set: DesignTokenSet) => DesignTokenSet }) =>
    Effect.gen(function* () {
      const before = server.tokens
      yield* Effect.yieldNow
      server.tokens = change(before)
      return { before, library: { tokens: server.tokens } as DesignLibrary }
    })
  return { ...(await importOriginal<object>()), changeTokensAtom: () => Atom.fn(write) }
})

const { changeTokens, travelTokens } = await import('../src/renderer/features/design/library/use-library.js')
const { addTheme } = await import('../src/renderer/features/design/library/token-changes.js')
const AtomRegistry = await import('effect/reactivity/AtomRegistry')

const themes = () => server.tokens.themes.join()

describe('undo for tokens', () => {
  beforeEach(() => {
    server.tokens = { themes: ['light'], tokens: [], fonts: [] }
  })

  it('takes one step for each key, however fast they come', async () => {
    const registry = AtomRegistry.make()
    const project = 'fast' as never
    const travel = (direction: 'undo' | 'redo') => travelTokens(registry, project, direction)
    await Promise.all([
      ...['a', 'b', 'c'].map(theme => changeTokens(registry, project, 'Failed', addTheme(theme))),
      travel('undo'),
      travel('undo'),
    ])
    expect(themes()).toBe('light,a')
    await Promise.all([travel('redo'), travel('redo'), travel('redo'), travel('undo')])
    expect(themes()).toBe('light,a,b')
  })

  it('leaves alone what someone else changed', async () => {
    const registry = AtomRegistry.make()
    const project = 'shared' as never
    await changeTokens(registry, project, 'Failed', addTheme('a'))
    server.tokens = addTheme('theirs')(server.tokens)
    await travelTokens(registry, project, 'undo')
    expect(themes()).toBe('light,a,theirs')
  })
})
