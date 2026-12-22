/** Kept free of Electron so these decisions are unit-testable. */

/** In DIPs. The orb's anchor is its circle's top-left. */
export interface Point {
  x: number
  y: number
}

export interface Rect extends Point {
  width: number
  height: number
}

export function offsetAnchor(origin: Point, dx: number, dy: number): Point {
  return { x: Math.round(origin.x + dx), y: Math.round(origin.y + dy) }
}

/** Right and bottom edges are exclusive. */
export function containsPoint(rect: Rect, point: Point): boolean {
  return point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height
}

/** Holds an open until the orb is on screen. A request older than `ttlMs` is dropped: the user has moved on. */
export interface HeldRequest<T> {
  hold: (request: T) => void
  take: () => T | null
  clear: () => void
}

export function createHeldRequest<T>(ttlMs: number, now: () => number = Date.now): HeldRequest<T> {
  let held: { request: T; at: number } | null = null
  return {
    hold: request => {
      held = { request, at: now() }
    },
    take: () => {
      const current = held
      held = null
      return current && now() - current.at <= ttlMs ? current.request : null
    },
    clear: () => {
      held = null
    },
  }
}

/**
 * The peek fires once per session, only after both the close to the tray and the panel data load, in either order.
 * `shown` consumes it only once it is displayed.
 */
export interface PeekGate {
  closed: () => boolean
  dataReady: () => boolean
  /** The panel is gone: the next one has to report its own data. */
  dataReleased: () => void
  pending: () => boolean
  shown: () => void
}

export function createPeekGate(): PeekGate {
  let closed = false
  let ready = false
  let fired = false
  const due = (): boolean => {
    if (fired || !closed || !ready) return false
    return true
  }
  return {
    closed: () => {
      closed = true
      return due()
    },
    dataReady: () => {
      ready = true
      return due()
    },
    dataReleased: () => {
      ready = false
    },
    pending: due,
    shown: () => {
      fired = true
    },
  }
}
