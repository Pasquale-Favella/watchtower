import * as Schema from 'effect/Schema'

const writable = Schema.mutableKey

/** In DIPs. The orb window is exactly this size and never resizes. */
export const ORB_SIZE = 64

/** In DIPs. */
export const ORB_PANEL_SIZE = { width: 360, height: 480 } as const

/** Which side of the panel the orb sits on: the panel always opens toward the display's centre. */
export const orbPlacementSchema = Schema.Struct({
  expanded: writable(Schema.Boolean),
  /** The first-close peek: shown without focus, and main folds it on its own timer. */
  peek: writable(Schema.Boolean),
  horizontal: writable(Schema.Literals(['left', 'right'])),
  vertical: writable(Schema.Literals(['top', 'bottom'])),
  /** When the user left the app window, in epoch milliseconds; null while it is on screen. */
  awaySince: writable(Schema.NullOr(Schema.Finite)),
})
export type OrbPlacement = Schema.Schema.Type<typeof orbPlacementSchema>

/** `open` is a user click, so the panel takes focus. Peeks are started by main only. */
export const orbPanelRequestSchema = Schema.Literals(['open', 'fold'])
export type OrbPanelRequest = Schema.Schema.Type<typeof orbPanelRequestSchema>
