import type { LegendListRef } from '@legendapp/list/react'
import { type Dispatch, type RefObject, useEffect, useLayoutEffect } from 'react'

import { SCROLL_PILL_SHOW_DELAY_MS, type TimelineFollowEvent, type TimelineFollowState } from './follow-state.js'

/**
 * Mirrors the list's own end and follow flags into the follow reducer. The reading position is saved when the
 * subscription ends.
 */
export function useTimelineFollowSubscription(
  listRef: RefObject<LegendListRef | null>,
  dispatch: Dispatch<TimelineFollowEvent>,
  rememberPosition: () => void,
): void {
  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const state = list.getState()
    const stopEnd = state.listen('isAtEnd', atEnd => {
      dispatch({ type: 'atEndChanged', atEnd })
    })
    const stopFollow = state.listen('isFollowingEnd', following => {
      dispatch({ type: following ? 'resume' : 'scrolledUp' })
    })
    return () => {
      rememberPosition()
      stopEnd()
      stopFollow()
    }
  }, [listRef, dispatch, rememberPosition])
}

/** The scroll-to-end pill appears only after it has been pending for a moment, so a brief scroll does not flash it. */
export function useScrollPillDelay(pill: TimelineFollowState['pill'], dispatch: Dispatch<TimelineFollowEvent>): void {
  useEffect(() => {
    if (pill !== 'pending') return
    const id = window.setTimeout(() => dispatch({ type: 'pillDelayElapsed' }), SCROLL_PILL_SHOW_DELAY_MS)
    return () => window.clearTimeout(id)
  }, [pill, dispatch])
}

/** Runs the callback after every commit in which its identity changed, before the browser paints. */
export function useRunOnLayout(callback: () => void): void {
  useLayoutEffect(callback, [callback])
}
