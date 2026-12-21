import { useAtomValue } from '@effect/atom-react'
import type {
  CheckoutCommitList,
  CheckoutScope,
  DiffFile,
  DiffSource,
} from '@watchtower/shared/schemas/checkout-inspection'
import { useLayoutEffect } from 'react'

import { useStableHandler } from '@/renderer/platform/hooks/use-stable-handler.js'
import { remoteData, remoteErrorMessage } from '@/renderer/platform/lib/remote.js'

import { checkoutCommitsQueryAtom } from './checkout-inspection-atoms.js'
import { diffPatchesAtom, diffPatchesKey, idleDiffPatchesAtom } from './diff-patch-atoms.js'
import { diffFileKey } from './diff-tree.js'
import { useCheckoutRead } from './use-checkout-inspection.js'

/**
 * The checkout's recent commits while `enabled`; null until they first arrive. A refresh keeps them on screen, and so
 * does a failed refresh.
 */
export function useDiffCommits(
  scope: CheckoutScope,
  enabled: boolean,
): { readonly data?: CheckoutCommitList; readonly error?: string } | null {
  const commits = useCheckoutRead(checkoutCommitsQueryAtom, enabled ? scope : null)
  const data = remoteData(commits)
  if (data !== null) return { data }
  const error = remoteErrorMessage(commits)
  return error === null ? null : { error }
}

export type { DiffPatchState } from './diff-patch-atoms.js'

/**
 * The patches of the diff `source` shows: the first four files at once, the rest in batches or as they are revealed.
 * A checkout refresh rereads them while the loaded ones stay on screen.
 */
export function useDiffReviewPatches(scope: CheckoutScope, source: DiffSource | null, ignoreWhitespace: boolean) {
  const { files, request } = useAtomValue(
    source === null ? idleDiffPatchesAtom : diffPatchesAtom(diffPatchesKey(scope, source, ignoreWhitespace)),
  )
  useLayoutEffect(() => {
    request(source?.files.slice(0, 4) ?? [])
  }, [request, source])

  const missing = source?.files.filter(file => !files.has(diffFileKey(file))) ?? []
  // Stable commands: the code view's lazy-load observers and header toggles keep their identity across renders.
  const requestFile = useStableHandler((path: string): void => {
    const file = source?.files.find(item => item.path === path)
    if (file) request([file])
  })
  const loadNext = useStableHandler((): void => request(missing.slice(0, 4)))
  const retryFile = useStableHandler((file: DiffFile): void => request([file], true))
  return { files, missing, requestFile, loadNext, retryFile }
}
