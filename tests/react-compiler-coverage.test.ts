import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

import { type NodePath, parseSync, transformSync, traverse, type types as t } from '@babel/core'
import { describe, expect, it } from 'vitest'

import { reactCompilerBabelPlugin } from '../react-compiler.config.js'

// React Compiler 1.0 skips a component or hook silently when it cannot compile it (lint does not report it; see
// .claude/skills/react/react-19.md, "Write code the compiler can compile"). This test compiles every renderer module
// with the same plugin options as the build and pins the set of skipped functions. A new skip fails it; so does a
// fixed one, until its entry is removed below. Shrink this list, never grow it without a reason in review.
const KNOWN_SKIPS: ReadonlyArray<string> = [
  'src/renderer/components/markdown/MarkdownMedia.tsx#MarkdownImage',
  'src/renderer/features/coach-skills/SaveSkillButton.tsx#SaveSkillButton',
  'src/renderer/features/models/quick-add-modal.tsx#QuickAddModal',
  'src/renderer/features/settings/aliases-pane.tsx#AliasesPane',
  'src/renderer/features/settings/harness-add-dialog.tsx#AddHarnessWizard',
  'src/renderer/features/settings/harness-pane-hooks.ts#useAction',
  'src/renderer/features/settings/mcp-pane.tsx#McpPane',
  'src/renderer/features/settings/pricing-pane.tsx#PricingPane',
  'src/renderer/features/settings/privacy-pane.tsx#PrivacyPane',
  'src/renderer/features/updates/use-updates-store.ts#useSidebarUpdatesStore',
  'src/renderer/features/workspace/PromptAnnotationChip.tsx#PromptAnnotationChip',
  'src/renderer/features/workspace/WorkspaceComposer.tsx#WorkspaceComposerContent',
  'src/renderer/features/workspace/WorkspaceImageAnnotation.tsx#WorkspaceImageAnnotation',
  'src/renderer/features/workspace/WorkspaceNewChat.tsx#WorkspaceNewChat',
  'src/renderer/features/workspace/WorkspaceProjectDialog.tsx#AddProjectPalette',
  'src/renderer/features/workspace/WorkspacePromptInput.tsx#WorkspacePromptInput',
  'src/renderer/features/workspace/browser-preview/WorkspaceBrowserPreview.tsx#WorkspaceBrowserPreview',
  'src/renderer/features/workspace/checkout-actions/use-checkout-actions.ts#useCheckoutActions',
  'src/renderer/features/workspace/checkout-navigation/use-checkout-navigation.ts#useCheckoutNavigation',
  'src/renderer/features/workspace/delegation/hooks.ts#useCancelDelegation',
  'src/renderer/features/workspace/devices/WorkspaceDevicePanel.tsx#WorkspaceDevicePanel',
  'src/renderer/features/workspace/devices/use-workspace-devices.ts#useWorkspaceDevices',
  'src/renderer/features/workspace/hooks.ts#useCreateWorktree',
  'src/renderer/features/workspace/pull-requests/use-pull-requests.ts#usePullRequestCommands',
  'src/renderer/features/workspace/right-panel/file-previews/PdfPreview.tsx#PdfPreview',
  'src/renderer/features/workspace/right-panel/file-previews/use-preview-source.ts#usePreviewSource',
  'src/renderer/features/workspace/right-panel/use-file-explorer-tree.ts#useFileExplorerTree',
  'src/renderer/features/workspace/side-chat/hooks.ts#useBringBackSideChat',
  'src/renderer/features/workspace/side-chat/hooks.ts#useCreateSideChat',
  'src/renderer/features/workspace/side-chat/hooks.ts#useDeleteSideChat',
  'src/renderer/features/workspace/terminal/use-terminal-adoption.ts#useTerminalAdoption',
]

const ROOT = join(import.meta.dirname, '..')
const SKIP_EVENTS = new Set(['CompileError', 'CompileSkip', 'PipelineError'])

function rendererModules(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return rendererModules(path)
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : []
  })
}

function parserPlugins(file: string): Array<'typescript' | 'jsx'> {
  return file.endsWith('x') ? ['typescript', 'jsx'] : ['typescript']
}

/** The name of the function at `start`: its declaration name or the variable it is bound to. */
function functionNameAt(code: string, file: string, start: t.SourceLocation['start'] | undefined): string {
  if (start === undefined) return '<unknown>'
  const ast = parseSync(code, {
    filename: file,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: parserPlugins(file) },
  })
  let name = '<anonymous>'
  if (ast === null) return name
  traverse(ast, {
    Function(path: NodePath<t.Function>) {
      const loc = path.node.loc?.start
      if (loc === undefined || loc.line !== start.line || loc.column !== start.column) return
      const id = 'id' in path.node ? path.node.id : null
      const parent = path.parentPath.node
      if (id) name = id.name
      else if (parent.type === 'VariableDeclarator' && parent.id.type === 'Identifier') name = parent.id.name
      path.stop()
    },
  })
  return name
}

function skippedFunctions(): string[] {
  const skipped = new Set<string>()
  const [plugin, options] = reactCompilerBabelPlugin
  for (const file of rendererModules(join(ROOT, 'src', 'renderer'))) {
    const code = readFileSync(file, 'utf8')
    const starts: Array<t.SourceLocation['start'] | undefined> = []
    transformSync(code, {
      filename: file,
      babelrc: false,
      configFile: false,
      code: false,
      parserOpts: { plugins: parserPlugins(file) },
      plugins: [
        [
          plugin,
          {
            ...options,
            logger: {
              logEvent(_filename: string | null, event: { kind: string; fnLoc?: t.SourceLocation | null }) {
                if (SKIP_EVENTS.has(event.kind)) starts.push(event.fnLoc?.start)
              },
            },
          },
        ],
      ],
    })
    const relativePath = relative(ROOT, file).replaceAll('\\', '/')
    for (const start of starts) skipped.add(`${relativePath}#${functionNameAt(code, file, start)}`)
  }
  return [...skipped].sort()
}

describe('React Compiler coverage', () => {
  it('skips only the known components and hooks', { timeout: 120_000 }, () => {
    const skipped = skippedFunctions()
    const known = new Set(KNOWN_SKIPS)
    const newlySkipped = skipped.filter(entry => !known.has(entry))
    const nowCompiled = KNOWN_SKIPS.filter(entry => !skipped.includes(entry))
    // A new skip: make the function compilable (react-19.md lists the constructs). Now compiled: remove its entry.
    expect({ newlySkipped, nowCompiled }).toEqual({ newlySkipped: [], nowCompiled: [] })
  })
})
