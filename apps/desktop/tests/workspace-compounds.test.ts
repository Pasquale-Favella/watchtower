import type { AgentRequest } from '@watchtower/shared/schemas/execution'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import { describe, expect, it } from '@watchtower/test-support/effect'
import { type ComponentType, createElement as h, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { Panel, PanelAction, PanelContent, PanelHeader, PanelTitle } from '../src/renderer/components/blocks/Panel.js'
import { ChatHeaderToggle, ChatHeaderToggleBadge } from '../src/renderer/features/workspace/conversation/chat-header.js'
import {
  ConversationDetailsDelegations,
  ConversationDetailsSections,
  ConversationDetailsWorkspace,
} from '../src/renderer/features/workspace/conversation-details/conversation-details.js'
import { defaultConversationDetailsItems } from '../src/renderer/features/workspace/conversation-details/conversation-details-items.js'
import {
  ProjectPalette,
  ProjectPaletteFooter,
  ProjectPaletteHeader,
  ProjectPaletteInput,
  ProjectPaletteList,
} from '../src/renderer/features/workspace/projects/project-palette.js'
import {
  RequestCard,
  RequestCardHeader,
  RequestCardIdentity,
} from '../src/renderer/features/workspace/requests/request-card.js'

const noop = () => undefined

/** createElement for parts whose props require children: the children are passed inside the props. */
function withChildren<P extends { readonly children: ReactNode }>(
  type: ComponentType<P>,
  props: Omit<P, 'children'>,
  ...children: ReactNode[]
) {
  return h(type, { ...props, children: children.length === 1 ? children[0] : children } as unknown as P)
}

describe('Panel', () => {
  it('renders the title and action in a header strip above the content', () => {
    const markup = renderToStaticMarkup(
      h(
        Panel,
        null,
        h(PanelHeader, null, h(PanelTitle, null, 'Top models'), h(PanelAction, null, 'Sorted by cost')),
        h(PanelContent, null, 'body'),
      ),
    )
    for (const slot of ['panel', 'panel-header', 'panel-title', 'panel-action', 'panel-content'])
      expect(markup).toContain(`data-slot="${slot}"`)
    expect(markup.indexOf('Top models')).toBeLessThan(markup.indexOf('Sorted by cost'))
    expect(markup.indexOf('Sorted by cost')).toBeLessThan(markup.indexOf('body'))
  })

  it('styles a link action with the accent colour and leaves the header out of a body-only panel', () => {
    expect(renderToStaticMarkup(h(PanelAction, { variant: 'link' }, 'See all'))).toContain('text-primary')
    expect(renderToStaticMarkup(h(Panel, null, h(PanelContent, null, 'body')))).not.toContain('panel-header')
  })
})

describe('ChatHeaderToggle', () => {
  it('exposes its label and pressed state, and is disabled without a toggle handler', () => {
    const pressed = renderToStaticMarkup(
      withChildren(ChatHeaderToggle, { label: 'Terminal', pressed: true, onToggle: noop }, 'icon'),
    )
    expect(pressed).toContain('aria-label="Terminal"')
    expect(pressed).toContain('aria-pressed="true"')
    expect(pressed).not.toContain('disabled=""')

    const unavailable = renderToStaticMarkup(
      withChildren(ChatHeaderToggle, { label: 'Right panel', pressed: false, onToggle: undefined }, 'icon'),
    )
    expect(unavailable).toContain('aria-pressed="false"')
    expect(unavailable).toContain('disabled=""')
  })

  it('marks the panel it controls as expanded while pressed', () => {
    const markup = renderToStaticMarkup(
      withChildren(
        ChatHeaderToggle,
        { label: 'Conversation details', pressed: true, onToggle: noop, controls: 'panel' },
        'icon',
      ),
    )
    expect(markup).toContain('aria-controls="panel"')
    expect(markup).toContain('aria-expanded="true"')
  })

  it('caps the badge at 99 and hides it at zero', () => {
    expect(renderToStaticMarkup(h(ChatHeaderToggleBadge, { count: 120 }))).toContain('99+')
    expect(renderToStaticMarkup(h(ChatHeaderToggleBadge, { count: 0 }))).toBe('')
  })
})

const approval: AgentRequest = {
  requestId: 'request-a',
  runId: 'run-a' as AgentRequest['runId'],
  generation: 3,
  kind: 'approval',
  prompt: 'Run this command?',
  questions: [],
}

describe('RequestCard', () => {
  it('shows the queue and delivery status in the header and the run identity below', () => {
    const markup = renderToStaticMarkup(
      h(
        RequestCard,
        { request: approval, runId: 'run-a', waitingCount: 2, delivery: 'uncertain', onRespond: noop },
        h(RequestCardHeader, { icon: null }),
        h(RequestCardIdentity),
      ),
    )
    expect(markup).toContain('aria-label="Approval request"')
    expect(markup).toContain('+2 waiting')
    expect(markup).toContain('Response delivery uncertain')
    expect(markup).toContain('Request identity')
    expect(markup).toContain('generation 3')
  })

  it('labels a question card and hides the queue status when nothing waits', () => {
    const markup = renderToStaticMarkup(
      h(
        RequestCard,
        {
          request: { ...approval, kind: 'question' },
          runId: 'run-a',
          waitingCount: 0,
          delivery: null,
          onRespond: noop,
        },
        h(RequestCardHeader, { icon: null }),
      ),
    )
    expect(markup).toContain('aria-label="Question"')
    expect(markup).not.toContain('waiting')
    expect(markup).not.toContain('delivery-status')
  })

  it('refuses a part rendered outside a card', () => {
    expect(() => renderToStaticMarkup(h(RequestCardIdentity))).toThrow('inside a RequestCard')
  })
})

const row = (id: string, disabled = false) => ({ id, icon: null, title: id, disabled, onActivate: noop })

describe('ProjectPalette', () => {
  it('wires the combobox to its listbox and highlights the first enabled row', () => {
    const markup = renderToStaticMarkup(
      withChildren(
        ProjectPalette,
        {
          label: 'Add project',
          rows: [row('off', true), row('local'), row('git')],
          resetKey: '',
          autoHighlight: true,
          submit: { label: 'Add', disabled: false, onSubmit: noop },
        },
        withChildren(
          ProjectPaletteHeader,
          { icon: null },
          h(ProjectPaletteInput, { placeholder: 'Find', value: '', onValueChange: noop }),
        ),
        h(ProjectPaletteList, { groupLabel: 'Sources' }),
        h(ProjectPaletteFooter),
      ),
    )
    const controls = /aria-controls="([^"]+)"/.exec(markup)?.[1]
    expect(markup).toContain('role="combobox" aria-label="Add project"')
    expect(markup).toContain(`role="listbox" id="${controls}" aria-label="Sources"`)
    expect(markup).toMatch(/aria-activedescendant="[^"]+-1"/)
    expect(markup.match(/aria-selected="true"/g)).toHaveLength(1)
    expect(markup).toContain('aria-label="Add (')
    expect(markup).not.toContain('aria-label="Back"')
  })

  it('shows a Back button and the empty message instead of options', () => {
    const markup = renderToStaticMarkup(
      withChildren(
        ProjectPalette,
        { label: 'Git URL', rows: [], resetKey: 'git', onBack: noop },
        withChildren(
          ProjectPaletteHeader,
          { icon: null },
          h(ProjectPaletteInput, { placeholder: 'URL', value: '', onValueChange: noop }),
        ),
        h(ProjectPaletteList, { emptyMessage: 'Enter a Git clone URL.' }),
        h(ProjectPaletteFooter),
      ),
    )
    expect(markup).toContain('aria-label="Back"')
    expect(markup).toContain('role="status"')
    expect(markup).toContain('Enter a Git clone URL.')
    expect(markup).not.toContain('role="listbox"')
  })
})

describe('ConversationDetailsSections', () => {
  const visible = defaultConversationDetailsItems

  it('renders nothing without a project, workspace, panel or task', () => {
    expect(
      renderToStaticMarkup(
        withChildren(
          ConversationDetailsSections,
          { target: {}, visible, activeRun: false },
          h(ConversationDetailsWorkspace),
        ),
      ),
    ).toBe('')
  })

  it('shows the workspace folder and a Files row from the shared target', () => {
    const markup = renderToStaticMarkup(
      withChildren(
        ConversationDetailsSections,
        {
          target: { projectId: 'project-a' as ProjectId, workspacePath: 'C:/work/app', onOpenFiles: noop },
          visible,
          activeRun: false,
        },
        h(ConversationDetailsWorkspace),
        h(ConversationDetailsDelegations),
      ),
    )
    expect(markup).toContain('aria-label="Workspace"')
    expect(markup).toContain('>app<')
    expect(markup).toContain('Files')
    expect(markup).toContain('role="status"')
  })

  it('hides a section the user turned off', () => {
    const markup = renderToStaticMarkup(
      withChildren(
        ConversationDetailsSections,
        { target: { workspacePath: 'C:/work/app' }, visible: { ...visible, workspace: false }, activeRun: false },
        h(ConversationDetailsWorkspace),
      ),
    )
    expect(markup).not.toContain('aria-label="Workspace"')
  })
})
