import { DesignRpcError } from '@watchtower/shared/rpc/design'
import * as Cause from 'effect/Cause'
import { AtomRegistry } from 'effect/reactivity'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { describe, expect, it } from 'vitest'

import { designAtom, shownNavigationAtom } from '@/renderer/features/design/design-atoms.js'
import { designNavigationAtom } from '@/renderer/features/design/design-navigation-atoms.js'

const designId = 'd-1' as never
const open = { projectId: 'p-1' as never, designId, pageId: 'page-1' as never }

const shownAfter = (code: DesignRpcError['code']) =>
  AtomRegistry.make({
    initialValues: [
      [designNavigationAtom, open],
      [designAtom(designId), AsyncResult.failure(Cause.fail(DesignRpcError.of(code)))],
    ],
  }).get(shownNavigationAtom)

describe('design navigation', () => {
  it('shows the library in place of a design that was deleted', () => {
    expect(shownAfter('not-found')).toEqual({ ...open, designId: null, pageId: null })
  })

  it('stays on a design that cannot be read for now', () => {
    expect(shownAfter('unavailable')).toEqual(open)
  })
})
