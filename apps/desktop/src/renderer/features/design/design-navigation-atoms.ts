import { designIdSchema, designPageIdSchema } from '@watchtower/shared/schemas/design'
import { projectIdSchema } from '@watchtower/shared/schemas/workspace'
import * as Schema from 'effect/Schema'

import { persistedAtom } from '@/renderer/platform/atoms/persisted.js'

const designNavigationSchema = Schema.Struct({
  projectId: Schema.NullOr(projectIdSchema),
  /** Null shows what the Project has. */
  designId: Schema.NullOr(designIdSchema),
  /** Without a design: the designs, or what they share. */
  shared: Schema.optionalKey(Schema.Boolean),
  /** Null, or a page that is gone, shows the first page. */
  pageId: Schema.NullOr(designPageIdSchema),
})
export type DesignNavigation = Schema.Schema.Type<typeof designNavigationSchema>

export const designNavigationAtom = persistedAtom('watchtower.design.navigation.v1', designNavigationSchema, {
  projectId: null,
  designId: null,
  pageId: null,
})
