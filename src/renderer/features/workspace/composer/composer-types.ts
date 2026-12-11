import type { usePromptAttachments } from '../prompt/prompt-context-hooks.js'

/** The attachment store a composer edits: one Conversation's, or a new chat's. */
export type PromptAttachments = ReturnType<typeof usePromptAttachments>

/** A native slash command the agent's session declares. */
export interface NativePromptCommand {
  readonly name: string
  readonly description: string
  readonly inputHint?: string
}

/** Lists /side and /btw, which only insert text; a disabled reason keeps them listed but unavailable. */
export interface SideChatCommands {
  readonly disabledReason: string | null
}
