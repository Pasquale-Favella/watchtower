import type { usePromptAttachments } from '../prompt/prompt-context-hooks.js'

export type PromptAttachments = ReturnType<typeof usePromptAttachments>

export interface NativePromptCommand {
  readonly name: string
  readonly description: string
  readonly inputHint?: string
}

/** These only insert text; a disabled reason keeps them listed but unavailable. */
export interface SideChatCommands {
  readonly disabledReason: string | null
}
