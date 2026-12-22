import type { ChatLinkTarget } from '@watchtower/shared/chat-links'
import { createContext, type ReactNode } from 'react'

export interface MarkdownNavigation {
  readonly workspacePath?: string | undefined
  readonly openFile?: ((path: string) => void) | undefined
  readonly loadImage?: ((path: string) => Promise<string | null>) | undefined
  readonly renderChatLink?: ((target: ChatLinkTarget, label: string) => ReactNode) | undefined
}

export const MarkdownNavigationContext = createContext<MarkdownNavigation>({})
