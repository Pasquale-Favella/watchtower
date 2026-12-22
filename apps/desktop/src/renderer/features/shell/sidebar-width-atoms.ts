import * as Schema from 'effect/Schema'

import { persistedAtom } from '@/renderer/platform/atoms/persisted.js'

/** Wider than this, the default window has no room left for the inline Conversation details card. */
export const SIDEBAR_DEFAULT_WIDTH = 288
export const SIDEBAR_WIDTH_BOUNDS = { minWidth: 240, maxWidth: 480, minContentWidth: 480 } as const

/** One width for both verticals: the sidebar is the same surface whichever one it shows. */
export const sidebarWidthAtom = persistedAtom(
  'watchtower.sidebar-width.v1',
  Schema.Number.check(
    Schema.isGreaterThanOrEqualTo(SIDEBAR_WIDTH_BOUNDS.minWidth),
    Schema.isLessThanOrEqualTo(SIDEBAR_WIDTH_BOUNDS.maxWidth),
  ),
  SIDEBAR_DEFAULT_WIDTH,
)
