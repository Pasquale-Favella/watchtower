import { type FocusEvent, type PointerEvent, useState } from 'react'

/** Marks every row of one assistant turn, so the rows act as one hover and focus group. */
export const TURN_ID_ATTRIBUTE = 'data-turn-id'

export function turnIdOf(target: EventTarget | null): string | null {
  const element = target as Partial<Pick<Element, 'closest'>> | null
  if (typeof element?.closest !== 'function') return null
  return element.closest(`[${TURN_ID_ATTRIBUTE}]`)?.getAttribute(TURN_ID_ATTRIBUTE) ?? null
}

export interface TurnHoverGroup {
  /** Turn ids. */
  readonly hovered: string | null
  readonly focused: string | null
  readonly handlers: {
    readonly onPointerOver: (event: PointerEvent<HTMLElement>) => void
    readonly onPointerLeave: () => void
    readonly onFocus: (event: FocusEvent<HTMLElement>) => void
    readonly onBlur: (event: FocusEvent<HTMLElement>) => void
  }
}

/** A response's content rows and its action row are separate virtualized rows, so a CSS group cannot span them. */
export function useTurnHoverGroup(): TurnHoverGroup {
  const [hovered, setHovered] = useState<string | null>(null)
  const [focused, setFocused] = useState<string | null>(null)
  return {
    hovered,
    focused,
    handlers: {
      onPointerOver: event => setHovered(turnIdOf(event.target)),
      onPointerLeave: () => setHovered(null),
      onFocus: event => setFocused(turnIdOf(event.target)),
      onBlur: event => setFocused(turnIdOf(event.relatedTarget)),
    },
  }
}

export function isTurnRevealed(group: Pick<TurnHoverGroup, 'hovered' | 'focused'>, turnId: string): boolean {
  return group.hovered === turnId || group.focused === turnId
}
