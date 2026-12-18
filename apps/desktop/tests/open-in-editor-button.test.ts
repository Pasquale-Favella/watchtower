import type { ExternalEditor } from '@watchtower/shared/schemas/external-editors'
import { describe, expect, it } from '@watchtower/test-support/effect'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { TooltipProvider } from '../src/renderer/components/ui/tooltip.js'
import {
  effectivePreferredEditor,
  type ExternalEditorPicker,
} from '../src/renderer/features/workspace/checkout-navigation/use-external-editors.js'
import { openUnavailableReason } from '../src/renderer/features/workspace/right-panel/editor-choices.js'
import { FileActionsMenu } from '../src/renderer/features/workspace/right-panel/FileActionsMenu.js'
import { OpenInEditorButton } from '../src/renderer/features/workspace/right-panel/OpenInEditorButton.js'

const vscode: ExternalEditor = { id: 'vscode', label: 'VS Code', icon: 'vscode' }
const zed: ExternalEditor = { id: 'zed', label: 'Zed', icon: 'zed' }
const none = () => undefined

function picker(
  editors: ExternalEditorPicker['editors'],
  preferred: ExternalEditorPicker['preferred'],
): ExternalEditorPicker {
  return { editors, preferred, remember: none, refresh: none, refreshing: false }
}

const ready = (data: readonly ExternalEditor[]): ExternalEditorPicker['editors'] => ({
  _tag: 'Ready',
  data,
  refreshing: false,
  staleError: null,
})

function render(node: ReactNode): string {
  return renderToStaticMarkup(createElement(TooltipProvider, null, node))
}

function button(state: ExternalEditorPicker, pending = false): string {
  return render(
    createElement(OpenInEditorButton, {
      picker: state,
      pending,
      onOpen: none,
      onReveal: none,
      onCopyPath: none,
    }),
  )
}

describe('preferred editor', () => {
  it('keeps the remembered editor while it is installed, else falls back to the first detected one', () => {
    expect(effectivePreferredEditor('zed', [vscode, zed])?.id).toBe('zed')
    expect(effectivePreferredEditor('cursor', [vscode, zed])?.id).toBe('vscode')
    expect(effectivePreferredEditor(null, [zed])?.id).toBe('zed')
    expect(effectivePreferredEditor('system', [])?.label).toBe('Default app')
    expect(effectivePreferredEditor(null, [])).toBeNull()
    expect(effectivePreferredEditor(null, null)).toBeNull()
  })
})

describe('open in editor pill', () => {
  it('opens in the preferred editor with its mark and name, beside the editor menu chevron', () => {
    const markup = button(picker(ready([vscode, zed]), zed))
    expect(markup).toContain('data-slot="file-open-in-editor"')
    expect(markup).toContain('aria-label="Open in Zed"')
    expect(markup).toContain('data-editor-icon="zed"')
    expect(markup).toMatch(/<span[^>]*>Zed<\/span>/)
    expect(markup).toContain('aria-label="Choose editor"')
    expect(markup).toMatch(/aria-disabled="false"[^>]*aria-label="Open in Zed"/)
  })

  it('stays focusable but disabled, with the reason, when no editor is installed', () => {
    const state = picker(ready([]), null)
    const markup = button(state)
    expect(markup).toMatch(/aria-disabled="true"[^>]*data-part="primary"|data-part="primary"[^>]*aria-disabled="true"/)
    expect(markup).toContain('aria-label="Open in editor"')
    expect(openUnavailableReason(state)).toBe('No code editors found. Install one, then refresh the list.')
    expect(openUnavailableReason(picker({ _tag: 'Loading' }, null))).toBe('Looking for installed editors…')
    expect(openUnavailableReason(picker(ready([vscode]), vscode))).toBeNull()
  })
})

describe('file actions menu', () => {
  it('is one labelled trigger; its grouped items are exercised in the e2e spec', () => {
    const markup = render(
      createElement(FileActionsMenu, {
        picker: picker(ready([vscode]), vscode),
        pending: false,
        writable: true,
        onOpen: none,
        onReveal: none,
        onCopyPath: none,
        onReference: none,
        onDownload: none,
        onSave: none,
      }),
    )
    expect(markup).toContain('aria-label="File actions"')
    expect(markup).toContain('aria-haspopup="menu"')
  })
})
