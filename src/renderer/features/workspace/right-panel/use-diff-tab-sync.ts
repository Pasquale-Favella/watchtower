import type { CodeViewHandle } from '@pierre/diffs/react'
import { type Dispatch, type RefObject, type SetStateAction, useEffect, useEffectEvent } from 'react'

import type { DiffSource } from '@/shared/schemas/checkout-inspection.js'

import type { ReviewAnnotationGroup } from '../review/AnnotationComment.js'
import type { DiffPatchState } from './diff-review-queries.js'
import { DIFF_PREFERENCES_KEY, type DiffReviewPreferences, writeExpandedDiffs } from './diff-review-state.js'
import { diffFileKey } from './diff-tree.js'
import { browserStorage } from './right-panel-state.js'

/** Writes the diff view preferences to local storage whenever they change. */
export function usePersistDiffPreferences(preferences: DiffReviewPreferences): void {
  useEffect(() => {
    try {
      localStorage.setItem(DIFF_PREFERENCES_KEY, JSON.stringify(preferences))
    } catch {
      /* Preferences remain local. */
    }
  }, [preferences])
}

/** Writes the expanded diff files of one source to local storage whenever they change. */
export function usePersistExpandedDiffs(collapseKey: string, expanded: ReadonlySet<string>): void {
  useEffect(() => {
    writeExpandedDiffs(browserStorage(), collapseKey, expanded)
  }, [collapseKey, expanded])
}

export interface DiffRevealRequest {
  readonly ownerKey: string
  readonly path: string
  readonly line: number
  readonly sectionId: string
  readonly mode: string
}

/** Delivers window requests to reveal a review comment in this owner's diff. */
export function useDiffRevealRequest(ownerKey: string, onReveal: (request: DiffRevealRequest) => void): void {
  const reveal = useEffectEvent(onReveal)
  useEffect(() => {
    function onRevealEvent(event: Event): void {
      const detail = (event as CustomEvent<DiffRevealRequest>).detail
      if (!detail || detail.mode !== 'diff' || detail.ownerKey !== ownerKey) return
      reveal(detail)
    }
    window.addEventListener('watchtower:reveal-review-comment', onRevealEvent)
    return () => window.removeEventListener('watchtower:reveal-review-comment', onRevealEvent)
  }, [ownerKey])
}

export interface PendingDiffReveal {
  readonly path: string
  readonly line: number
  readonly sectionId: string
}

interface DiffFolds {
  readonly key: string
  readonly values: ReadonlySet<string>
}

interface PendingDiffRevealOptions {
  readonly pendingRef: RefObject<PendingDiffReveal | null>
  readonly viewer: RefObject<CodeViewHandle<ReviewAnnotationGroup, undefined> | null>
  readonly sectionId: string
  readonly source: DiffSource | null
  readonly patches: {
    readonly files: ReadonlyMap<string, DiffPatchState>
    readonly requestFile: (path: string) => void
  }
  readonly collapsed: ReadonlySet<string>
  readonly expanded: ReadonlySet<string>
  readonly collapseKey: string
  readonly setFolds: Dispatch<SetStateAction<DiffFolds>>
}

/**
 * Finishes a pending reveal once its diff section is on screen: requests the file, unfolds it,
 * and scrolls to the line after its patch has loaded.
 */
export function usePendingDiffReveal(options: PendingDiffRevealOptions): void {
  const { pendingRef, viewer, sectionId, source, patches, collapsed, expanded, collapseKey, setFolds } = options
  useEffect(() => {
    const pending = pendingRef.current
    if (!pending || pending.sectionId !== sectionId) return
    const file = source?.files.find(candidate => candidate.path === pending.path)
    if (!file) return
    patches.requestFile(file.path)
    const key = diffFileKey(file)
    if (collapsed.has(key)) {
      const next = new Set(expanded)
      next.add(key)
      setFolds({ key: collapseKey, values: next })
      return
    }
    if (!patches.files.has(key)) return
    pendingRef.current = null
    const frame = requestAnimationFrame(() =>
      viewer.current?.scrollTo({ type: 'line', id: key, lineNumber: pending.line, align: 'center' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [pendingRef, viewer, sectionId, source, patches, collapsed, expanded, collapseKey, setFolds])
}
