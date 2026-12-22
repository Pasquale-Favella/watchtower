import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import {
  claimContentWidth,
  clampSidebarWidth,
  sidebarWidthCss,
  withContentClaim,
} from '../src/renderer/components/ui/sidebar-width.js'
import { SidebarTaskRowContent } from '../src/renderer/features/workspace/sidebar/SidebarTaskRowContent.js'

const bounds = { minWidth: 240, maxWidth: 480, minContentWidth: 480 }

describe('sidebar width', () => {
  it('stays within its own limits and leaves the content its minimum width', () => {
    expect(clampSidebarWidth(bounds, 100, 1600)).toBe(240)
    expect(clampSidebarWidth(bounds, 900, 1600)).toBe(480)
    expect(clampSidebarWidth(bounds, 400, 800)).toBe(320)
    expect(clampSidebarWidth(bounds, 400, 600)).toBe(240)
  })

  it('yields to the width the content claims, until the claim ends', () => {
    const properties = new Map<string, string>()
    const wrapper = {
      style: {
        setProperty: (name: string, value: string) => properties.set(name, value),
        removeProperty: (name: string) => properties.delete(name),
        getPropertyValue: (name: string) => properties.get(name) ?? '',
      },
    }
    const node = { closest: () => wrapper } as unknown as HTMLElement
    const release = claimContentWidth(900)(node)
    expect(clampSidebarWidth(withContentClaim(bounds, node), 400, 1200)).toBe(300)
    expect(clampSidebarWidth(withContentClaim(bounds, node), 400, 1000)).toBe(240)
    release?.()
    expect(withContentClaim(bounds, node)).toBe(bounds)
  })

  it('states the same window limit in CSS around the chosen width', () => {
    expect(sidebarWidthCss({ ...bounds, width: 400 })).toBe(
      'max(240px, min(400px, 100vw - var(--sidebar-content-claim, 480px)))',
    )
  })
})

describe('one-line chat rows', () => {
  const render = (props: Partial<Parameters<typeof SidebarTaskRowContent>[0]>) =>
    renderToStaticMarkup(
      createElement(SidebarTaskRowContent, {
        slim: true,
        title: 'Fix the parser',
        projectId: 'project',
        projectName: 'Watchtower',
        mood: null,
        tone: null,
        statusLabel: null,
        elapsedTime: '3h',
        harnessKind: null,
        modelName: null,
        branch: null,
        activeDelegates: 0,
        ...props,
      }),
    )

  it('name what waits for the user and keep the elapsed time for quiet chats', () => {
    const approval = render({ mood: 'approval', tone: 'amber', statusLabel: 'Approval needed' })
    expect(approval).toContain('>Approval<')
    expect(approval).not.toContain('3h')
    expect(render({ mood: 'question', tone: 'indigo', statusLabel: 'Answer needed' })).toContain('>Question<')
    expect(render({})).toContain('3h')
  })

  it('show running work through the mascot alone', () => {
    const running = render({ mood: 'working', tone: 'blue', statusLabel: 'Running' })
    expect(running).toContain('<svg')
    expect(running).not.toContain('Running')
    expect(running).not.toContain('3h')
  })
})
