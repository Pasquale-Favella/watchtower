import { useAtomRefresh, useAtomValue } from '@effect/atom-react'
import type { PromptAttachment } from '@watchtower/shared/schemas/prompt-context'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'

import { remoteOfWith } from '@/renderer/platform/hooks/use-remote-query.js'
import { type Remote, type RemoteError, remoteLoading, remoteNonNull } from '@/renderer/platform/lib/remote.js'

import { idlePromptAttachmentPreviewAtom, promptAttachmentPreviewQueryAtom } from './prompt-context-atoms.js'

const PREVIEW_FAILED: RemoteError = { kind: 'failed', message: 'Could not load this attachment preview.' }
const PREVIEW_UNAVAILABLE: RemoteError = { kind: 'failed', message: 'Preview is not available for this attachment.' }

const previewFailed = (): RemoteError => PREVIEW_FAILED

export interface PromptAttachmentSource {
  /** The attachment's preview data URL. Loading until `enabled`, and again while a retry runs. */
  readonly source: Remote<string>
  /** Reads the preview again. */
  readonly retry: () => void
}

/** The preview of one attachment while `enabled`, shared by every view showing the same attachment. */
export function usePromptAttachmentSource(attachment: PromptAttachment, enabled: boolean): PromptAttachmentSource {
  const atom = enabled ? promptAttachmentPreviewQueryAtom(JSON.stringify(attachment)) : idlePromptAttachmentPreviewAtom
  const result = useAtomValue(atom)
  const retry = useAtomRefresh(atom)
  // A retry of a preview that never loaded reads as loading again, not as the failure it replaces.
  const retrying = result.waiting && Option.isNone(AsyncResult.value(result))
  return {
    source:
      !enabled || retrying ? remoteLoading : remoteNonNull(remoteOfWith(result, previewFailed), PREVIEW_UNAVAILABLE),
    retry,
  }
}
