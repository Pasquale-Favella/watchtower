import type {
  CheckoutScope,
  DiffFile,
  DiffSource,
  FilePatch,
  FilePatchRequest,
} from '@watchtower/shared/schemas/checkout-inspection'
import * as Option from 'effect/Option'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { runtime as windowRuntime } from '@/renderer/platform/renderer-runtime.js'

import { settleWhileLive } from '../settle-while-live.js'
import { runWorkspaceOperation } from '../workspace-operation.js'
import { checkoutFilePatchAtom } from './checkout-inspection-atoms.js'
import { CHECKOUT_INSPECTION_KEY, checkoutInspectionKey } from './checkout-refresh-atoms.js'
import { resolvedDiffSelector } from './diff-review-state.js'
import { diffFileKey } from './diff-tree.js'
import { createReadQueue } from './patch-read-queue.js'
import { describeInspectionFailure, type InspectionFailure } from './use-checkout-inspection.js'

export interface DiffPatchState {
  readonly data?: FilePatch | undefined
  readonly error?: InspectionFailure | undefined
}

/** One diff view's patches: those settled so far, and the command that asks for more. */
export interface DiffPatches {
  readonly files: ReadonlyMap<string, DiffPatchState>
  /**
   * Requests patches as one batch and commits every result in a single update, so a batch of four lands as one
   * render of the code view instead of four. A loaded patch is not read again unless `force`d, and a file already in
   * flight joins that read.
   */
  readonly request: (batch: readonly DiffFile[], force?: boolean) => void
}

export type DiffPatchRead = (registry: AtomRegistry.AtomRegistry, request: FilePatchRequest) => Promise<FilePatch>

type DiffSourceIdentity = Pick<DiffSource, 'id' | 'kind' | 'baseRef' | 'headRef'>

interface DiffPatchTarget {
  readonly scope: CheckoutScope
  readonly source: DiffSourceIdentity
  readonly ignoreWhitespace: boolean
}

/** The diff a view shows: its checkout, its compared source and the whitespace preference, not the file list. */
export function diffPatchesKey(scope: CheckoutScope, source: DiffSourceIdentity, ignoreWhitespace: boolean): string {
  const { id, kind, baseRef, headRef } = source
  return JSON.stringify({ scope, source: { id, kind, baseRef, headRef }, ignoreWhitespace } satisfies DiffPatchTarget)
}

const NO_PATCHES: ReadonlyMap<string, DiffPatchState> = new Map()
/** Patch reads one diff view keeps in flight; the checkout worker serves four requests at a time. */
const PATCH_READ_CONCURRENCY = 4

/**
 * One diff view's patches per `diffPatchesKey`. Reads go through one queue per view, at most four at a time, and a
 * refresh of the checkout rereads every patch asked for so far while the loaded ones stay on screen. A read settling
 * after a refresh superseded it, or after the view closed, is dropped.
 */
export function createDiffPatchesFamily(factory: Atom.RuntimeFactory, read: DiffPatchRead) {
  return Atom.family((key: string) => {
    const target = JSON.parse(key) as DiffPatchTarget
    const selector = resolvedDiffSelector(target.source, target.ignoreWhitespace)
    const enqueue = createReadQueue(PATCH_READ_CONCURRENCY)
    /** Every file asked for, so a refresh knows what to read again. */
    const requested = new Map<string, DiffFile>()
    return factory.withReactivity([CHECKOUT_INSPECTION_KEY, checkoutInspectionKey(target.scope)])(
      Atom.readable((get): DiffPatches => {
        let live = true
        get.addFinalizer(() => {
          live = false
        })
        const isLive = () => live
        const flight = new Map<string, Promise<FilePatch>>()
        const previous = get.self<DiffPatches>()
        const request = (batch: readonly DiffFile[], force = false): void => {
          if (!live) return
          const reads = batch.flatMap(file => {
            const fileKey = diffFileKey(file)
            requested.set(fileKey, file)
            const underway = flight.get(fileKey)
            if (underway) return [{ key: fileKey, read: underway }]
            if (!force && current.files.get(fileKey)?.data !== undefined) return []
            const patch = enqueue(
              () =>
                read(get.registry, {
                  ...target.scope,
                  source: selector,
                  path: file.path,
                  ...(file.previousPath ? { previousPath: file.previousPath } : {}),
                  includeContents: true,
                }),
              isLive,
            )
            flight.set(fileKey, patch)
            void patch.finally(() => flight.delete(fileKey)).catch(() => undefined)
            return [{ key: fileKey, read: patch }]
          })
          if (reads.length === 0) return
          settleWhileLive(
            Promise.allSettled(reads.map(({ read: patch }) => patch)),
            isLive,
            results => {
              const files = new Map(current.files)
              reads.forEach(({ key: fileKey }, index) => {
                const result = results[index]
                files.set(
                  fileKey,
                  result?.status === 'fulfilled'
                    ? { data: result.value }
                    : { error: describeInspectionFailure(result?.reason) },
                )
              })
              current = { files, request }
              get.setSelf(current)
            },
            () => undefined,
          )
        }
        // A refresh keeps the loaded patches on screen until their rereads land.
        let current: DiffPatches = {
          files: Option.match(previous, { onNone: () => NO_PATCHES, onSome: patches => patches.files }),
          request,
        }
        // Rereads start once this refresh has settled, never inside it.
        if (Option.isSome(previous)) queueMicrotask(() => request([...requested.values()], true))
        return current
      }),
    )
  })
}

export const diffPatchesAtom = createDiffPatchesFamily(windowRuntime, (registry, request) =>
  runWorkspaceOperation(registry, checkoutFilePatchAtom, request),
)

export const idleDiffPatchesAtom: Atom.Atom<DiffPatches> = Atom.make<DiffPatches>({
  files: NO_PATCHES,
  request: () => undefined,
})
