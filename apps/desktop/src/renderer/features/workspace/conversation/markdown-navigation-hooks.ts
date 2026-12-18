import { checkoutFilePathSchema, type CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import * as Schema from 'effect/Schema'
import { useCallback } from 'react'

import { isEmbeddedMarkdownImage } from '@/renderer/components/markdown/markdown-url'

import { checkoutReadFileAtom } from '../right-panel/checkout-inspection-atoms.js'
import { useWorkspaceOperation } from '../use-workspace-operation.js'

const isCheckoutFilePath = Schema.is(checkoutFilePathSchema)

export function useMarkdownImageLoader(
  scope: CheckoutScope | null,
): ((path: string) => Promise<string | null>) | undefined {
  const read = useWorkspaceOperation(checkoutReadFileAtom)
  const projectId = scope?.projectId
  const checkoutId = scope?.checkoutId
  const load = useCallback(
    async (path: string): Promise<string | null> => {
      if (!projectId || !isCheckoutFilePath(path)) return null
      const result = await read({ projectId, ...(checkoutId ? { checkoutId } : {}), path })
      if (result.truncated || !result.previewDataUrl || !isEmbeddedMarkdownImage(result.previewDataUrl)) return null
      return result.previewDataUrl
    },
    [projectId, checkoutId, read],
  )
  return scope === null ? undefined : load
}
