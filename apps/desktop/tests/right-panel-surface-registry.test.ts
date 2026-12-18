import { describe, expect, it } from '@watchtower/test-support/effect'
import { File, Globe, SquareTerminal } from 'lucide-react'

import {
  clampResizableSize,
  dragResizeTarget,
  keyboardResizeTarget,
} from '../src/renderer/components/ui/resizable-math.js'
import type { RightPanelSurface } from '../src/renderer/features/workspace/right-panel/right-panel-state.js'
import {
  confirmSurfaceClose,
  createSurfaceRegistry,
  launcherEntries,
  releaseSurface,
  type RightPanelSurfaceDefinition,
  surfaceTitle,
} from '../src/renderer/features/workspace/right-panel/surface-registry.js'

const add = () => undefined

function definition(overrides: Partial<RightPanelSurfaceDefinition>): RightPanelSurfaceDefinition {
  return { kinds: [], icon: File, render: () => null, ...overrides }
}

describe('right panel surface registry', () => {
  it('finds the definition that owns a surface kind, the first listed winning', () => {
    const terminal = definition({ kinds: ['terminal'], icon: SquareTerminal })
    const shadow = definition({ kinds: ['terminal', 'browser'] })
    const registry = createSurfaceRegistry([terminal, shadow])

    expect(registry.definitionFor('terminal:one')).toBe(terminal)
    expect(registry.definitionFor('browser:tab')).toBe(shadow)
    expect(registry.definitionFor('diff')).toBeUndefined()
  })

  it('titles a tab from its definition and falls back to the surface label', () => {
    const registry = createSurfaceRegistry([
      definition({ kinds: ['browser'], title: surface => `Page ${surface.slice(8)}` }),
      definition({ kinds: ['terminal'] }),
    ])

    expect(surfaceTitle(registry, 'browser:42')).toBe('Page 42')
    expect(surfaceTitle(registry, 'terminal:one')).toBe('Terminal')
    expect(surfaceTitle(registry, 'file:src%2Findex.ts')).toBe('index.ts')
  })

  it('lists launcher entries in definition order and leaves out surfaces without one', () => {
    const registry = createSurfaceRegistry([
      definition({
        kinds: ['browser'],
        icon: Globe,
        launcher: { label: 'Browser', hint: 'Open a browser tab', onAdd: add },
      }),
      definition({ kinds: ['file'] }),
      definition({
        kinds: ['pull-requests', 'pull-request'],
        launcher: { label: 'Pull requests', hint: 'Choose a project', onAdd: undefined },
      }),
    ])

    expect(launcherEntries(registry)).toEqual([
      { kind: 'browser', icon: Globe, label: 'Browser', hint: 'Open a browser tab', onAdd: add },
      { kind: 'pull-requests', icon: File, label: 'Pull requests', hint: 'Choose a project', onAdd: undefined },
    ])
  })

  it('asks the owning definition before closing and releases through it', async () => {
    const released: RightPanelSurface[] = []
    const registry = createSurfaceRegistry([
      definition({
        kinds: ['terminal'],
        beforeClose: surface => Promise.resolve(surface !== 'terminal:busy'),
        release: surface => {
          released.push(surface)
        },
      }),
    ])

    expect(await confirmSurfaceClose(registry, 'terminal:idle')).toBe(true)
    expect(await confirmSurfaceClose(registry, 'terminal:busy')).toBe(false)
    expect(await confirmSurfaceClose(registry, 'diff')).toBe(true)
    await releaseSurface(registry, 'terminal:idle')
    await releaseSurface(registry, 'diff')
    expect(released).toEqual(['terminal:idle'])
  })
})

describe('resizable panel sizes', () => {
  const rightDocked = { orientation: 'horizontal', edge: 'start', step: 16, minSize: 360 } as const

  it('grows a right-docked panel with ArrowLeft and shrinks it with ArrowRight', () => {
    expect(keyboardResizeTarget('ArrowLeft', 540, rightDocked)).toBe(556)
    expect(keyboardResizeTarget('ArrowRight', 540, rightDocked)).toBe(524)
    expect(keyboardResizeTarget('ArrowUp', 540, rightDocked)).toBeNull()
    expect(keyboardResizeTarget('Enter', 540, rightDocked)).toBeNull()
  })

  it('follows the arrows of a vertical panel whose handle is on its end edge', () => {
    const options = { orientation: 'vertical', edge: 'end', step: 10, minSize: 100 } as const
    expect(keyboardResizeTarget('ArrowDown', 200, options)).toBe(210)
    expect(keyboardResizeTarget('ArrowUp', 200, options)).toBe(190)
    expect(keyboardResizeTarget('ArrowLeft', 200, options)).toBeNull()
  })

  it('sends Home to the minimum and End to the maximum, unbounded until clamped', () => {
    expect(keyboardResizeTarget('Home', 540, rightDocked)).toBe(360)
    expect(keyboardResizeTarget('End', 540, rightDocked)).toBe(Number.POSITIVE_INFINITY)
    expect(keyboardResizeTarget('End', 540, { ...rightDocked, maxSize: 900 })).toBe(900)
  })

  it('grows a start-edge panel as the pointer moves towards the start', () => {
    expect(dragResizeTarget(540, 1000, 900, 'start')).toBe(640)
    expect(dragResizeTarget(540, 1000, 900, 'end')).toBe(440)
  })

  it('clamps and rounds into the bounds', () => {
    expect(clampResizableSize(300, 360, 800)).toBe(360)
    expect(clampResizableSize(900, 360, 800)).toBe(800)
    expect(clampResizableSize(512.6, 360, undefined)).toBe(513)
  })
})
