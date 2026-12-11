import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { useStableHandler } from '@/renderer/platform/hooks/use-stable-handler.js'
import type {
  CheckoutCommitList,
  CheckoutScope,
  DiffFile,
  DiffSource,
  FilePatch,
} from '@/shared/schemas/checkout-inspection.js'

import { settleWhileLive } from '../settle-while-live.js'
import { useWorkspaceOperation } from '../use-workspace-operation.js'
import { checkoutCommitsQueryAtom, checkoutFilePatchAtom } from './checkout-inspection-atoms.js'
import { resolvedDiffSelector } from './diff-review-state.js'
import { diffFileKey } from './diff-tree.js'
import { createReadQueue } from './patch-read-queue.js'
import { describeInspectionFailure, type InspectionFailure, useCheckoutRead } from './use-checkout-inspection.js'
import { useCheckoutRevision } from './use-checkout-refresh.js'

/** The checkout's recent commits while `enabled`; null until they first arrive. A refresh keeps them on screen. */
export function useDiffCommits(
  scope: CheckoutScope,
  enabled: boolean,
): { readonly data?: CheckoutCommitList; readonly error?: string } | null {
  const commits = useCheckoutRead(checkoutCommitsQueryAtom, enabled ? scope : null)
  if (commits.data !== null) return { data: commits.data }
  return commits.error === null ? null : { error: commits.error.message }
}

export interface DiffPatchState {
  readonly data?: FilePatch | undefined
  readonly error?: InspectionFailure | undefined
}

const NO_PATCHES: ReadonlyMap<string, DiffPatchState> = new Map()
/** Patch reads one diff view keeps in flight; the checkout worker serves four requests at a time. */
const PATCH_READ_CONCURRENCY = 4

/** Four initial requests, then batches or individual reveals. Every write is tied to its source generation. */
export function useDiffReviewPatches(scope: CheckoutScope, source: DiffSource | null, ignoreWhitespace: boolean) {
  const revision = useCheckoutRevision(scope)
  const execute = useWorkspaceOperation(checkoutFilePatchAtom)
  const identity = JSON.stringify([scope, source?.id, source?.kind, source?.baseRef, source?.headRef, ignoreWhitespace])
  const [settled, setSettled] = useState<{
    readonly identity: string
    readonly files: ReadonlyMap<string, DiffPatchState>
  }>(() => ({ identity, files: new Map() }))
  const flight = useRef(new Map<string, Promise<FilePatch>>())
  const cache = useRef(new Map<string, FilePatch>())
  const current = useRef({ identity, generation: 0, scope, source, ignoreWhitespace })
  const mounted = useRef(true)
  const [enqueue] = useState(() => createReadQueue(PATCH_READ_CONCURRENCY))
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  /**
   * Requests patches as one batch and commits every result in a single update, so a batch of four lands as one
   * render of the code view instead of four. A cached patch is not read again unless `force`d, and a file already in
   * flight joins that read.
   */
  const request = useCallback(
    (batch: readonly DiffFile[], force = false): void => {
      const context = current.current
      if (!context.source) return
      const source = context.source
      const reads = batch.flatMap(file => {
        const key = diffFileKey(file)
        const requestKey = `${context.identity}:${context.generation}:${key}`
        const underway = flight.current.get(requestKey)
        if (underway) return [{ key, read: underway }]
        if (!force && cache.current.has(`${context.identity}:${key}`)) return []
        const read = enqueue(
          () =>
            execute({
              ...context.scope,
              source: resolvedDiffSelector(source, context.ignoreWhitespace),
              path: file.path,
              ...(file.previousPath ? { previousPath: file.previousPath } : {}),
              includeContents: true,
            }),
          () =>
            mounted.current &&
            context.identity === current.current.identity &&
            context.generation === current.current.generation,
        )
        flight.current.set(requestKey, read)
        void read.finally(() => flight.current.delete(requestKey)).catch(() => undefined)
        return [{ key, read }]
      })
      if (reads.length === 0) return
      settleWhileLive(
        Promise.allSettled(reads.map(({ read }) => read)),
        () =>
          mounted.current &&
          context.identity === current.current.identity &&
          context.generation === current.current.generation,
        results => {
          const settledReads = reads.map(({ key }, index): readonly [string, DiffPatchState] => {
            const result = results[index]
            if (result?.status === 'fulfilled') {
              cache.current.set(`${context.identity}:${key}`, result.value)
              return [key, { data: result.value }]
            }
            return [key, { error: describeInspectionFailure(result?.reason) }]
          })
          setSettled(previous => ({
            identity: context.identity,
            files: new Map([...(previous.identity === context.identity ? previous.files : []), ...settledReads]),
          }))
        },
        () => undefined,
      )
    },
    [execute, enqueue],
  )

  useLayoutEffect(() => {
    if (current.current.identity !== identity) cache.current.clear()
    current.current = { identity, generation: current.current.generation + 1, scope, source, ignoreWhitespace }
    const initial =
      source?.files.filter((file, index) => index < 4 || cache.current.has(`${identity}:${diffFileKey(file)}`)) ?? []
    request(initial, true)
  }, [identity, revision, request, scope, source, ignoreWhitespace])

  const files = settled.identity === identity ? settled.files : NO_PATCHES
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
