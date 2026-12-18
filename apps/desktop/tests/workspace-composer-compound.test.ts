import { RegistryContext } from '@effect/atom-react'
import type { ConversationId, TaskId } from '@watchtower/shared/schemas/workspace'
import type { SideChatBinding } from '@watchtower/shared/schemas/workspace-side-chats'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { createElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '@/renderer/components/ui/tooltip.js'
import {
  ComposerActions,
  ComposerAttachmentNotice,
  ComposerContextStrip,
  ComposerInput,
  ComposerNotices,
  ComposerRoot,
  ComposerSendButton,
  ComposerStopButton,
} from '@/renderer/features/workspace/composer/Composer.js'
import type { PromptAttachments } from '@/renderer/features/workspace/composer/composer-types.js'
import { startSideChat } from '@/renderer/features/workspace/composer/side-chat-start.js'
import { emptyPendingStartStore } from '@/renderer/features/workspace/pending-start/pending-start-state.js'

const attachments = {
  items: [],
  add: () => undefined,
  remove: () => undefined,
  clearCaptured: () => undefined,
} as unknown as PromptAttachments

function render(element: ReactElement): string {
  const registry = AtomRegistry.make()
  try {
    return renderToStaticMarkup(
      createElement(RegistryContext.Provider, { value: registry }, createElement(TooltipProvider, null, element)),
    )
  } finally {
    registry.dispose()
  }
}

function composer(props: { readonly mentions?: 'all' | 'no-files'; readonly hint?: string }, children: ReactNode) {
  return createElement(
    ComposerRoot,
    {
      scope: { projectId: null },
      value: '',
      onChange: () => undefined,
      onKeyDown: () => undefined,
      maxLength: 100,
      attachments,
      className: 'root-extra',
      'aria-label': 'Test composer',
      ...props,
    },
    children,
  )
}

describe('compound Composer', () => {
  it('marks every part with its data-slot and passes className and props through', () => {
    const markup = render(
      composer({ hint: 'Enter to send' }, [
        createElement(
          ComposerInput,
          { key: 'input', className: 'input-extra' },
          createElement(
            ComposerActions,
            { className: 'actions-extra' },
            createElement(ComposerStopButton, { primary: true, onClick: () => undefined }),
            createElement(ComposerSendButton, { disabled: true }),
          ),
        ),
        createElement(ComposerContextStrip, { key: 'strip', className: 'strip-extra' }, 'strip'),
      ]),
    )
    for (const slot of [
      'composer',
      'composer-input',
      'composer-toolbar',
      'composer-actions',
      'composer-stop-button',
      'composer-send-button',
      'composer-context-strip',
      'composer-hint',
    ])
      expect(markup).toContain(`data-slot="${slot}"`)
    for (const extra of ['root-extra', 'input-extra', 'actions-extra', 'strip-extra']) expect(markup).toContain(extra)
    expect(markup).toContain('aria-label="Test composer"')
    expect(markup).toContain('Enter to send')
  })

  it('names the send button by what it does while a Run is active', () => {
    expect(render(createElement(ComposerSendButton))).toContain('aria-label="Send"')
    expect(render(createElement(ComposerSendButton, { busy: true }))).toContain('aria-label="Queue follow-up"')
    expect(render(createElement(ComposerStopButton))).toContain('aria-label="Stop Run"')
  })

  it('offers file mentions only under the default mention policy', () => {
    expect(render(composer({}, createElement(ComposerInput)))).toContain('Ask anything. @ files, / commands, $ skills')
    const noFiles = render(composer({ mentions: 'no-files' }, createElement(ComposerInput)))
    expect(noFiles).toContain('Ask anything. / commands, $ skills')
    expect(noFiles).not.toContain('@ files')
  })

  it('renders notices without a root and refuses root-bound parts outside one', () => {
    expect(render(createElement(ComposerNotices, { className: 'notices-extra' }, 'note'))).toContain(
      'data-slot="composer-notices"',
    )
    expect(render(createElement(ComposerAttachmentNotice))).toContain('has not confirmed support for these attachments')
    expect(() => render(createElement(ComposerActions))).toThrow('inside <ComposerRoot>')
  })
})

describe('startSideChat', () => {
  const binding = {
    id: 'side-1',
    taskId: 'task-side' as TaskId,
    conversationId: 'conversation-side' as ConversationId,
    checkoutId: 'checkout-1',
  } as unknown as SideChatBinding
  const agent = {
    connection: { connectionId: 'connection-1', driverId: 'driver-1' } as never,
    canStart: true,
    modelId: 'model-1',
    modeId: '',
    accessMode: 'full-access' as const,
    configValues: {},
  }
  const input = {
    parentTaskId: 'task-parent' as TaskId,
    parentConversationId: 'conversation-parent' as ConversationId,
  }
  function deps(startRun: () => Promise<unknown>) {
    return {
      create: vi.fn(async () => binding),
      remove: vi.fn(async () => true),
      capture: vi.fn((captured: { readonly conversationId: ConversationId; readonly command: unknown }) => ({
        ...emptyPendingStartStore,
        records: { [captured.conversationId]: { command: captured.command } } as never,
      })),
      discard: vi.fn(),
      startRun: vi.fn(startRun),
    }
  }

  it('starts the first Run in the side chat on the binding checkout', async () => {
    const d = deps(async () => undefined)
    await expect(startSideChat({ ...input, prompt: 'look at this', agent }, d)).resolves.toBe(binding)
    expect(d.startRun).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: 'task-side',
        conversationId: 'conversation-side',
        checkoutId: 'checkout-1',
        prompt: 'look at this',
        modelId: 'model-1',
        modeId: null,
      }),
    )
    expect(d.remove).not.toHaveBeenCalled()
  })

  it('removes a side chat whose first Run did not start and rethrows', async () => {
    const d = deps(async () => {
      throw new Error('refused')
    })
    await expect(startSideChat({ ...input, prompt: 'go', agent }, d)).rejects.toThrow('refused')
    expect(d.discard).toHaveBeenCalledWith('conversation-side', expect.any(String))
    expect(d.remove).toHaveBeenCalledWith({ id: 'side-1', parentTaskId: 'task-parent', onlyIfUnused: true })
  })

  it('refuses to start without a ready agent and opens an empty side chat without one', async () => {
    const d = deps(async () => undefined)
    await expect(startSideChat({ ...input, prompt: 'go', agent: { ...agent, canStart: false } }, d)).rejects.toThrow(
      'Connect an agent',
    )
    expect(d.remove).toHaveBeenCalledOnce()
    const empty = deps(async () => undefined)
    await expect(startSideChat({ ...input, prompt: '', agent: { ...agent, connection: null } }, empty)).resolves.toBe(
      binding,
    )
    expect(empty.startRun).not.toHaveBeenCalled()
  })
})
