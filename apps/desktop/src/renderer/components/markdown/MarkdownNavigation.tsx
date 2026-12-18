import type { ChatLinkTarget } from '@watchtower/shared/chat-links'
import { createContext, type ReactNode } from 'react'

export interface MarkdownNavigation {
  readonly workspacePath?: string | undefined
  readonly openFile?: ((path: string) => void) | undefined
  readonly loadImage?: ((path: string) => Promise<string | null>) | undefined
  /** Renders a chat link. Without it, a chat link shows its label as text. */
  readonly renderChatLink?: ((target: ChatLinkTarget, label: string) => ReactNode) | undefined
}

export const MarkdownNavigationContext = createContext<MarkdownNavigation>({})
