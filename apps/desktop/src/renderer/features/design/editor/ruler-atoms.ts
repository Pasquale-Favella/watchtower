import type { DesignPageId } from '@watchtower/shared/schemas/design'
import * as Atom from 'effect/reactivity/Atom'
import * as Schema from 'effect/Schema'

import { persistedAtom } from '@/renderer/platform/atoms/persisted.js'

import type { Box } from '../camera.js'

const pageGuidesSchema = Schema.Struct({
  /** Lines from top to bottom, at these distances from the left. */
  x: Schema.Array(Schema.Finite),
  y: Schema.Array(Schema.Finite),
})
export type PageGuides = typeof pageGuidesSchema.Type

const NONE: PageGuides = { x: [], y: [] }

/** Rulers and guides help one person on one computer, so they are not part of the design. */
const rulersAtom = persistedAtom(
  'watchtower.design.rulers.v1',
  Schema.Struct({ shown: Schema.Boolean, guides: Schema.Record(Schema.String, pageGuidesSchema) }),
  { shown: false, guides: {} },
)

export const rulersShownAtom = Atom.writable(
  get => get(rulersAtom).shown,
  (context, shown: boolean) => context.set(rulersAtom, { ...context.get(rulersAtom), shown }),
)

export const pageGuidesAtom = Atom.family((pageId: DesignPageId) =>
  Atom.writable(
    get => get(rulersAtom).guides[pageId] ?? NONE,
    (context, guides: PageGuides) => {
      const stored = context.get(rulersAtom)
      context.set(rulersAtom, { ...stored, guides: { ...stored.guides, [pageId]: guides } })
    },
  ),
)

const FAR = 1e6

/** Boxes to snap to. A guide is out of reach on the axis it runs along. */
export const guideBoxes = ({ x, y }: PageGuides): readonly Box[] => [
  ...x.map(at => ({ x: at, y: -FAR, width: 0, height: 0 })),
  ...y.map(at => ({ x: -FAR, y: at, width: 0, height: 0 })),
]
