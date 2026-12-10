import { useEffect, useState } from 'react'

import type { PromptAttachment } from '@/shared/schemas/prompt-context.js'

import { usePromptAttachmentPreview } from './prompt-context-hooks.js'
import { settleWhileLive } from '../settle-while-live.js'

type PreviewResult = {
  readonly id: string
  readonly source: string | null
  readonly error: string | null
}

export function usePromptAttachmentSource(
  attachment: PromptAttachment,
  enabled: boolean,
): { readonly source: string | null; readonly error: string | null; readonly retry: () => void } {
  const preview = usePromptAttachmentPreview()
  const [result, setResult] = useState<PreviewResult | null>(null)
  const [attempt, setAttempt] = useState(0)
  const current = result?.id === attachment.id ? result : null
  const source = current?.source ?? null
  useEffect(() => {
    if (!enabled || source) return
    let active = true
    settleWhileLive(
      preview(attachment),
      () => active,
      value =>
        setResult({
          id: attachment.id,
          source: value,
          error: value ? null : 'Preview is not available for this attachment.',
        }),
      () => setResult({ id: attachment.id, source: null, error: 'Could not load this attachment preview.' }),
    )
    return () => {
      active = false
    }
  }, [attachment, enabled, preview, attempt, source])
  return {
    source,
    error: current?.error ?? null,
    retry: () => {
      setResult(null)
      setAttempt(value => value + 1)
    },
  }
}
