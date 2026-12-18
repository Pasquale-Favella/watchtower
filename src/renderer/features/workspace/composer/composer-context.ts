import { createContext, type RefObject, use } from 'react'

import type { PromptInputHandle } from '../prompt/WorkspacePromptEditor.js'
import type { AgentPickerControl } from './AgentPicker.js'
import type { NativePromptCommand, PromptAttachments, SideChatCommands } from './composer-types.js'
import type { usePromptIntake } from './use-prompt-intake.js'
import type { PromptMenuScope } from './use-prompt-menu.js'

/** Which mentions the composer offers: every kind, or none that point at files (a chat with no folder of its own). */
export type ComposerMentionPolicy = 'all' | 'no-files'

export type ComposerScope = PromptMenuScope

export interface ComposerDraft {
  readonly value: string
  readonly onChange: (value: string) => void
  /** Keys the editor and its menus leave unhandled, such as Enter to send. */
  readonly onKeyDown: (event: globalThis.KeyboardEvent) => void
  readonly maxLength: number
}

export interface ComposerContextValue {
  readonly scope: ComposerScope
  readonly draft: ComposerDraft
  readonly attachments: PromptAttachments
  readonly mentions: ComposerMentionPolicy
  readonly inputRef: RefObject<PromptInputHandle | null>
  readonly agentPickerRef: RefObject<AgentPickerControl | null> | undefined
  readonly history: readonly string[] | undefined
  readonly nativeCommands: readonly NativePromptCommand[] | undefined
  readonly sideChat: SideChatCommands | undefined
  readonly reviewOwnerKey: string | undefined
  readonly onOpenFile: ((path: string) => void) | undefined
  readonly placeholder: string | undefined
  readonly autoFocus: boolean | undefined
  /** The id of the hint under the composer while it shows, for the editor's `aria-describedby`. */
  readonly hintId: string | undefined
  readonly intake: ReturnType<typeof usePromptIntake>
  readonly stashOrRestore: () => void
}

export const ComposerContext = createContext<ComposerContextValue | null>(null)

/** The enclosing `ComposerRoot`; every composer part but the notices renders inside one. */
export function useComposer(): ComposerContextValue {
  const context = use(ComposerContext)
  if (!context) throw new Error('Composer parts must be rendered inside <ComposerRoot>.')
  return context
}
