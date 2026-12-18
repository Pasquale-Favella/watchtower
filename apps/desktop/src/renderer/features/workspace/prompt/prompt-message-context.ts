import type { PromptAttachment } from '@watchtower/shared/schemas/prompt-context'
import { createContext } from 'react'

export const PromptMessageAttachmentsContext = createContext<readonly PromptAttachment[]>([])
