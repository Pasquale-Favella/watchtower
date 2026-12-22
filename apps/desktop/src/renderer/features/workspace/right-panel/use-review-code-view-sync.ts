import type { CodeViewHandle } from '@pierre/diffs/react'
import { type RefCallback, type RefObject, useCallback, useEffect, useEffectEvent } from 'react'

import type { ReviewAnnotationGroup } from '../review/AnnotationComment.js'
import type { CodeSearchMatch } from './code-processing-protocol.js'
import { useReviewCommentReveal } from './use-review-comment-reveal.js'

type ReviewViewer = RefObject<CodeViewHandle<ReviewAnnotationGroup, undefined> | null>

/** On the frame after either changes. */
export function useRevealLine(viewer: ReviewViewer, id: string, line: number | null | undefined): void {
  useEffect(() => {
    if (line == null) return
    const frame = requestAnimationFrame(() =>
      viewer.current?.scrollTo({ id, type: 'line', lineNumber: line, align: 'center' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [viewer, id, line])
}

export function useRevealReviewComment(viewer: ReviewViewer, id: string, ownerKey: string, path: string): void {
  useReviewCommentReveal(ownerKey, request => {
    if (request.path !== path) return
    requestAnimationFrame(() =>
      viewer.current?.scrollTo({ id, type: 'line', lineNumber: request.line, align: 'center' }),
    )
  })
}

/** Listens for presses outside `root`. */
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

export function useFocusOnRequest(target: RefObject<HTMLElement | null>, request: number): void {
  useEffect(() => {
    if (!request) return
    const frame = requestAnimationFrame(() => target.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [target, request])
}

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

/** A root margin only extends past what the scroll container itself clips, so observe against that container. */
function scrollContainerOf(element: Element): Element | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if (overflowY === 'auto' || overflowY === 'scroll') return node
  }
  return null
}

/** Runs until the returned cleanup disconnects. */
function observeVisibility(element: Element, onVisible: () => void, margin: string): () => void {
  const observer = new IntersectionObserver(
    entries => {
      if (entries.some(entry => entry.isIntersecting)) onVisible()
    },
    { root: scrollContainerOf(element), rootMargin: margin },
  )
  observer.observe(element)
  return () => observer.disconnect()
}

/**
 * Re-arms after `remaining` changes, so a sentinel that stays in range keeps loading batch after batch. A fresh
 * observer redelivers the current intersection, so `onLoad` must keep its identity across renders or every render asks
 * for another batch.
 */
export function useLoadWhenVisible(onLoad: () => void, remaining: number, margin = '0px'): RefCallback<HTMLElement> {
  return useCallback(
    (element: HTMLElement | null) =>
      element && remaining > 0 ? observeVisibility(element, onLoad, margin) : undefined,
    [onLoad, remaining, margin],
  )
}

/** `onRequest` must be a stable command, so the request is made once per change rather than on every render. */
export function useRequestWhileNeeded(
  path: string,
  needed: boolean,
  onRequest: (path: string) => void,
): RefCallback<HTMLElement> {
  return useCallback(
    (element: HTMLElement | null) => {
      if (element && needed) onRequest(path)
    },
    [path, needed, onRequest],
  )
}
