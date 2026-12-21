import { chatLinkToken, findChatLinks } from '@watchtower/shared/chat-links'
import type { TaskId } from '@watchtower/shared/schemas/workspace'
import { describe, expect, it } from 'vitest'

import {
  sidebarTaskArchiveBlock,
  sidebarTaskCopyText,
  sidebarTaskMenu,
  type SidebarTaskMenuEntry,
} from '../src/renderer/features/workspace/sidebar/sidebar-task-menu.js'
import type { SidebarTask } from '../src/renderer/features/workspace/sidebar/sidebar-task-pages.js'
import { openContextMenuFromKeyboard } from '../src/renderer/platform/lib/context-menu-keyboard.js'

type MenuTask = Pick<SidebarTask, 'id' | 'title' | 'status' | 'runtime'>

function task(overrides: { status?: SidebarTask['status']; runtime?: Partial<SidebarTask['runtime']> } = {}): MenuTask {
  return {
    id: 'task-1' as TaskId,
    title: 'Fix [flaky] login',
    status: overrides.status ?? 'open',
    runtime: {
      runStatus: null,
      pendingRequestKind: null,
      latestRun: null,
      ...overrides.runtime,
    } as SidebarTask['runtime'],
  }
}

const latestRun = (branch: string | null) =>
  ({
    runId: 'run-1',
    driverId: 'fixture',
    connectionId: 'fixture',
    modelId: null,
    branch,
    activityAt: '2026-12-01T00:00:00Z',
  }) as unknown as NonNullable<SidebarTask['runtime']['latestRun']>

function labels(groups: ReadonlyArray<ReadonlyArray<SidebarTaskMenuEntry>>): unknown {
  return groups.map(group =>
    group.map(entry => (entry.kind === 'submenu' ? [entry.label, entry.items.map(item => item.label)] : entry.label)),
  )
}

function item(groups: ReadonlyArray<ReadonlyArray<SidebarTaskMenuEntry>>, action: string) {
  for (const entry of groups.flat()) {
    if (entry.kind === 'item' && entry.action === action) return entry
    if (entry.kind === 'submenu') {
      const child = entry.items.find(candidate => candidate.action === action)
      if (child) return child
    }
  }
  return undefined
}

describe('sidebarTaskMenu', () => {
  it('groups rename, the copy actions and archive', () => {
    expect(labels(sidebarTaskMenu(task(), { archivePending: false }))).toEqual([
      ['Rename…'],
      ['Copy link', ['Copy other', ['Chat ID']]],
      ['Archive'],
    ])
    expect(item(sidebarTaskMenu(task(), { archivePending: false }), 'rename')?.shortcut).toBe('F2')
  })

  it('offers the branch only when the latest run has one', () => {
    const withBranch = sidebarTaskMenu(task({ runtime: { latestRun: latestRun('feature/login') } }), {
      archivePending: false,
    })
    expect(labels(withBranch)).toContainEqual(['Copy link', ['Copy other', ['Chat ID', 'Branch']]])
    const noBranch = sidebarTaskMenu(task({ runtime: { latestRun: latestRun(null) } }), { archivePending: false })
    expect(item(noBranch, 'copyBranch')).toBeUndefined()
  })

  it('turns Archive into Unarchive for an archived chat', () => {
    const groups = sidebarTaskMenu(task({ status: 'archived' }), { archivePending: false })
    expect(item(groups, 'archive')).toBeUndefined()
    expect(item(groups, 'unarchive')).toMatchObject({ label: 'Unarchive', disabled: false })
  })

  it('disables archiving while a run is live, delegates run, or an archive is pending', () => {
    const archive = (target: MenuTask, archivePending = false) =>
      item(sidebarTaskMenu(target, { archivePending }), 'archive')?.disabled
    expect(archive(task())).toBe(false)
    expect(archive(task(), true)).toBe(true)
    expect(archive(task({ runtime: { runStatus: 'running' } }))).toBe(true)
    expect(archive(task({ runtime: { pendingRequestKind: 'approval' } }))).toBe(true)
    expect(archive(task({ runtime: { delegatedChildren: { total: 2, active: 1, attention: 0 } } }))).toBe(true)
    expect(archive(task({ runtime: { runStatus: 'completed' } }))).toBe(false)
  })
})

describe('sidebarTaskArchiveBlock', () => {
  it('names the chat run before its delegates', () => {
    expect(sidebarTaskArchiveBlock(task().runtime)).toBeNull()
    expect(
      sidebarTaskArchiveBlock(
        task({ runtime: { runStatus: 'awaitingInput', delegatedChildren: { total: 1, active: 1, attention: 0 } } })
          .runtime,
      ),
    ).toBe('run')
    expect(
      sidebarTaskArchiveBlock(task({ runtime: { delegatedChildren: { total: 1, active: 1, attention: 0 } } }).runtime),
    ).toBe('delegates')
  })
})

describe('sidebarTaskCopyText', () => {
  it('copies the chat link as the composer chat token, which reads back as this chat', () => {
    const text = sidebarTaskCopyText('copyLink', task())
    expect(text).toBe(chatLinkToken('Fix [flaky] login', { taskId: 'task-1' }))
    // The trailing space is the delimiter the composer needs to turn the pasted token into a chip.
    expect(text).toBe('[Fix flaky login](watchtower-chat://task-1) ')
    expect(findChatLinks(text ?? '')).toMatchObject([{ taskId: 'task-1', label: 'Fix flaky login' }])
  })

  it('copies the raw chat id and the latest branch', () => {
    expect(sidebarTaskCopyText('copyId', task())).toBe('task-1')
    expect(sidebarTaskCopyText('copyBranch', task({ runtime: { latestRun: latestRun('feature/login') } }))).toBe(
      'feature/login',
    )
    expect(sidebarTaskCopyText('copyBranch', task())).toBeNull()
  })
})

describe('openContextMenuFromKeyboard', () => {
  it('ignores keys other than Shift+F10 and the ContextMenu key', () => {
    let prevented = false
    const event = (key: string, shiftKey: boolean) => ({
      key,
      shiftKey,
      currentTarget: {} as Element,
      preventDefault: () => {
        prevented = true
      },
    })
    expect(openContextMenuFromKeyboard(event('F10', false))).toBe(false)
    expect(openContextMenuFromKeyboard(event('Enter', true))).toBe(false)
    expect(prevented).toBe(false)
  })

  it('opens the menu at the element corner for Shift+F10 and the ContextMenu key', () => {
    const dispatched: Array<{ type: string; clientX: number; clientY: number }> = []
    const original = globalThis.MouseEvent
    globalThis.MouseEvent = class {
      readonly type: string
      readonly clientX: number
      readonly clientY: number
      constructor(type: string, init: MouseEventInit) {
        this.type = type
        this.clientX = init.clientX ?? 0
        this.clientY = init.clientY ?? 0
      }
    } as unknown as typeof MouseEvent
    try {
      const target = {
        getBoundingClientRect: () => ({ left: 12, bottom: 40 }),
        dispatchEvent: (menu: { type: string; clientX: number; clientY: number }) => {
          dispatched.push({ type: menu.type, clientX: menu.clientX, clientY: menu.clientY })
          return true
        },
      } as unknown as Element
      for (const [key, shiftKey] of [
        ['F10', true],
        ['ContextMenu', false],
      ] as const) {
        let prevented = false
        const opened = openContextMenuFromKeyboard({
          key,
          shiftKey,
          currentTarget: target,
          preventDefault: () => {
            prevented = true
          },
        })
        expect(opened).toBe(true)
        expect(prevented).toBe(true)
      }
    } finally {
      globalThis.MouseEvent = original
    }
    expect(dispatched).toEqual([
      { type: 'contextmenu', clientX: 12, clientY: 40 },
      { type: 'contextmenu', clientX: 12, clientY: 40 },
    ])
  })
})
