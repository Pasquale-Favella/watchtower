import type { CodeViewHandle } from '@pierre/diffs/react'
import { type RefObject, useEffect, useEffectEvent } from 'react'

import type { ReviewAnnotationGroup } from '../review/AnnotationComment.js'
import type { CodeSearchMatch } from './code-processing-protocol.js'

type ReviewViewer = RefObject<CodeViewHandle<ReviewAnnotationGroup, undefined> | null>

/** Scrolls the viewer to `line` of item `id` on the frame after either changes. */
export function useRevealLine(viewer: ReviewViewer, id: string, line: number | null | undefined): void {
  useEffect(() => {
    if (line == null) return
    const frame = requestAnimationFrame(() =>
      viewer.current?.scrollTo({ id, type: 'line', lineNumber: line, align: 'center' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [viewer, id, line])
}

/** Scrolls to a review comment when the window asks to reveal one in this owner's file. */
export function useRevealReviewComment(viewer: ReviewViewer, id: string, ownerKey: string, path: string): void {
  useEffect(() => {
    function revealComment(event: Event): void {
      const detail = (event as CustomEvent<{ ownerKey: string; path: string; line: number }>).detail
      if (detail.ownerKey !== ownerKey || detail.path !== path) return
      requestAnimationFrame(() =>
        viewer.current?.scrollTo({ id, type: 'line', lineNumber: detail.line, align: 'center' }),
      )
    }
    window.addEventListener('watchtower:reveal-review-comment', revealComment)
    return () => window.removeEventListener('watchtower:reveal-review-comment', revealComment)
  }, [viewer, id, ownerKey, path])
}

/** Calls `onOutside` for every pointer press outside `root` while `enabled`. */
export function useOutsidePointerDown(
  root: RefObject<HTMLElement | null>,
  enabled: boolean,
  onOutside: () => void,
): void {
  const outside = useEffectEvent(onOutside)
  useEffect(() => {
    if (!enabled) return
    function pointerDown(event: PointerEvent): void {
      if (event.composedPath().some(node => node === root.current)) return
      outside()
    }
    document.addEventListener('pointerdown', pointerDown)
    return () => document.removeEventListener('pointerdown', pointerDown)
  }, [root, enabled])
}

/** Focuses `target` on the frame after each new non-zero `request`. */
export function useFocusOnRequest(target: RefObject<HTMLElement | null>, request: number): void {
  useEffect(() => {
    if (!request) return
    const frame = requestAnimationFrame(() => target.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [target, request])
}

/** Unfolds the file of the current search match, then scrolls to and selects its line. */
export function useRevealSearchMatch(
  viewer: ReviewViewer,
  match: CodeSearchMatch | undefined,
  onUnfoldFile: (id: string) => void,
): void {
  useEffect(() => {
    if (!match) return
    onUnfoldFile(match.id)
    const frame = requestAnimationFrame(() => {
      viewer.current?.scrollTo({
        id: match.id,
        type: 'line',
        lineNumber: match.line,
        side: match.side,
        align: 'center',
      })
      viewer.current?.setSelectedLines({
        id: match.id,
        range: { start: match.line, end: match.line, side: match.side },
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [viewer, match, onUnfoldFile])
}

/** Calls `onLoad` whenever `sentinel` scrolls into view; re-arms after `remaining` changes. */
export function useLoadWhenVisible(
  sentinel: RefObject<HTMLElement | null>,
  onLoad: () => void,
  remaining: number,
): void {
  useEffect(() => {
    const element = sentinel.current
    if (!element) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) onLoad()
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [sentinel, onLoad, remaining])
}
