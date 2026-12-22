import { type CSSProperties, useEffect, useState } from 'react'

export type ConversationDetailsMode = 'inline' | 'popover'

/** Keep in sync with the inline card's width. */
export const CONVERSATION_DETAILS_WIDTH = 280
/** Between the card and the container edge. */
export const CONVERSATION_DETAILS_GAP = 12
/** Between the card and the conversation content. */
export const CONVERSATION_DETAILS_CLEARANCE = 32
const MIN_CONVERSATION_WIDTH = 640
const CONVERSATION_PADDING = 32
const MIN_CARD_HEIGHT = 160

/** While the inline card is shown. */
export function conversationDetailsReservedWidth(): number {
  return CONVERSATION_DETAILS_WIDTH + CONVERSATION_DETAILS_GAP + CONVERSATION_DETAILS_CLEARANCE
}

/** Keeps the chat lane centered until it would touch the card. */
export const CONVERSATION_DETAILS_LANE_INSET = `clamp(0px, calc(${conversationDetailsReservedWidth() * 2}px + 46rem - 100%), ${conversationDetailsReservedWidth()}px)`

/** Scrollers stay full width so their scrollbar keeps to the edge; only the chat lane inside them steps aside. */
export const CONVERSATION_DETAILS_LANE_STYLE = {
  '--chat-lane-inset-end': CONVERSATION_DETAILS_LANE_INSET,
} as CSSProperties

/** Narrow containers fall back to the popover. */
export function resolveConversationDetailsLayout(width: number, height: number): ConversationDetailsMode {
  const fitsWidth = width - conversationDetailsReservedWidth() - CONVERSATION_PADDING >= MIN_CONVERSATION_WIDTH
  const fitsHeight = height - CONVERSATION_DETAILS_GAP * 2 >= MIN_CARD_HEIGHT
  return fitsWidth && fitsHeight ? 'inline' : 'popover'
}

export function useConversationDetailsLayout(): {
  readonly measureContainer: (node: HTMLDivElement | null) => void
  readonly mode: ConversationDetailsMode
} {
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const [size, setSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 })

  useEffect(() => {
    if (!container) return
    const observer = new ResizeObserver(entries => {
      const entry = entries[0]
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [container])

  return {
    measureContainer: setContainer,
    mode: resolveConversationDetailsLayout(size.width, size.height),
  }
}
