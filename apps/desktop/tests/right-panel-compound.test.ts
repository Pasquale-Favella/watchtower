import { describe, expect, it } from '@watchtower/test-support/effect'
import { File, Globe, SquareTerminal } from 'lucide-react'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { TooltipProvider } from '../src/renderer/components/ui/tooltip.js'
import type { RightPanelSurface } from '../src/renderer/features/workspace/right-panel/right-panel-state.js'
import * as RightPanel from '../src/renderer/features/workspace/right-panel/RightPanel.js'
import type { RightPanelSurfaceDefinition } from '../src/renderer/features/workspace/right-panel/surface-registry.js'
import type { RightPanelControls } from '../src/renderer/features/workspace/right-panel/use-right-panel.js'

function controls(overrides: Partial<RightPanelControls>): RightPanelControls {
  const none = () => undefined
  return {
    open: true,
    surfaces: [],
    active: null,
    maximized: false,
    toggle: none,
    setOpen: none,
    openSurface: none,
    addSurface: () => 'terminal:new',
    openFile: () => 'file:new',
    activate: none,
    closeSurface: none,
    closeOthers: none,
    closeToRight: none,
    closeAll: none,
    move: none,
    moveTo: none,
    transferTo: none,
    toggleMaximized: none,
    addMenuRequest: 0,
    ...overrides,
  }
}

function surfaces(rendered: Array<{ surface: RightPanelSurface; visible: boolean }>): RightPanelSurfaceDefinition[] {
  return [
    {
      kinds: ['browser'],
      icon: Globe,
      launcher: { label: 'Browser', hint: 'Open a browser tab', onAdd: () => undefined },
      title: () => 'Fixture page',
      render: (surface, visible) => {
        rendered.push({ surface, visible })
        return createElement('p', { 'data-body': surface }, 'browser body')
      },
    },
    {
      kinds: ['terminal'],
      icon: SquareTerminal,
      launcher: { label: 'Terminal', hint: 'Choose a project first', onAdd: undefined },
      tabAccessibleName: (_surface, title) => `${title}, running`,
      render: (surface, visible) => {
        rendered.push({ surface, visible })
        return createElement('p', { 'data-body': surface }, 'terminal body')
      },
      overlay: createElement('div', { 'data-overlay': 'terminal' }),
    },
    { kinds: ['file'], icon: File, render: () => null },
  ]
}

function render(panel: RightPanelControls, definitions: RightPanelSurfaceDefinition[]): string {
  const frame = createElement(
    RightPanel.Frame,
    null,
    createElement(RightPanel.Header, null, createElement(RightPanel.Tabs)),
    createElement(RightPanel.Launcher),
    createElement(RightPanel.Surfaces),
  )
  const tree: ReactNode = createElement(RightPanel.Root, { controls: panel, surfaces: definitions, children: frame })
  return renderToStaticMarkup(createElement(TooltipProvider, null, tree))
}

function tabs(markup: string): Array<{ selected: string; label: string | undefined }> {
  return [...markup.matchAll(/<button[^>]*role="tab"[^>]*>/g)].map(([tag]) => ({
    selected: /aria-selected="(true|false)"/.exec(tag)?.[1] ?? '',
    label: /aria-label="([^"]*)"/.exec(tag)?.[1],
  }))
}

describe('RightPanel compound', () => {
  it('renders a tab per surface and mounts only the shown one, tied to its tab', () => {
    const rendered: Array<{ surface: RightPanelSurface; visible: boolean }> = []
    const markup = render(
      controls({ surfaces: ['terminal:one', 'browser:two'], active: 'browser:two' }),
      surfaces(rendered),
    )

    expect(tabs(markup)).toEqual([
      { selected: 'false', label: 'Terminal, running' },
      { selected: 'true', label: undefined },
    ])
    expect(markup).toContain('Fixture page')
    expect(rendered).toEqual([{ surface: 'browser:two', visible: true }])
    expect(markup).not.toContain('data-slot="right-panel-launcher"')
    const panel = /<div role="tabpanel"[^>]*>/.exec(markup)?.[0] ?? ''
    const tabId = /role="tab" id="([^"]+)"/.exec(markup.slice(markup.indexOf('aria-selected="true"') - 400))?.[1]
    expect(panel).toContain(`aria-labelledby="${tabId}"`)
    expect(panel).toContain('data-slot="right-panel-surface"')
    expect(markup).toContain('data-overlay="terminal"')
  })

  it('mounts nothing while the panel is hidden', () => {
    const rendered: Array<{ surface: RightPanelSurface; visible: boolean }> = []
    render(controls({ open: false, surfaces: ['browser:two'], active: 'browser:two' }), surfaces(rendered))

    expect(rendered).toEqual([])
  })

  it('docks as a resizable aside with a keyboard-focusable splitter', () => {
    const markup = render(controls({ surfaces: ['browser:two'], active: 'browser:two' }), surfaces([]))

    const aside = /<aside[^>]*>/.exec(markup)?.[0] ?? ''
    expect(aside).toContain('aria-label="Right panel"')
    expect(aside).toContain('data-slot="workspace-right-panel"')
    expect(markup).toMatch(/<aside[^>]*style="[^"]*width:540px;min-width:360px/)
    const handle = /<div[^>]*role="separator"[^>]*>/.exec(markup)?.[0] ?? ''
    expect(handle).toContain('tabindex="0"')
    expect(handle).toContain('aria-orientation="vertical"')
    expect(handle).toContain('aria-valuemin="360"')
    expect(handle).toContain('aria-valuenow="540"')
    expect(handle).toContain('aria-label="Resize right panel"')
    expect(handle).toContain('data-slot="resizable-handle"')
  })

  it('drops the splitter and the fixed width while maximized', () => {
    const markup = render(controls({ surfaces: ['browser:two'], active: 'browser:two', maximized: true }), surfaces([]))

    expect(markup).toMatch(/<aside[^>]*data-maximized="true"/)
    expect(markup).not.toContain('role="separator"')
    expect(markup).not.toContain('width:540px')
  })

  it('shows the launcher from the registered surfaces while no tab is open', () => {
    const markup = render(controls({ surfaces: [] }), surfaces([]))

    const items = [...markup.matchAll(/<button[^>]*data-slot="right-panel-launcher-item"[^>]*>.*?<\/button>/g)].map(
      ([button]) => ({ label: button.replace(/<[^>]+>/g, ''), disabled: /\sdisabled=""/.test(button) }),
    )
    expect(items).toEqual([
      { label: 'Browser', disabled: false },
      { label: 'Terminal', disabled: true },
    ])
  })
})
