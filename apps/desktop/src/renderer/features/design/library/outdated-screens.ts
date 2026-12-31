import { DesignRpcError } from '@watchtower/shared/rpc/design'
import type { DesignId, DesignScreen } from '@watchtower/shared/schemas/design'
import { componentMark, type DesignLibrary, type DesignLibraryUse } from '@watchtower/shared/schemas/design-library'
import * as Effect from 'effect/Effect'

import { ApplicationClient } from '@/renderer/platform/lib/application-rpc.js'

import { refsIn, updateEdits } from '../editor/component-revision.js'
import { openDocument, serializeDocument } from '../editor/document.js'
import { addedBy, applyEdits } from '../editor/edits.js'
import { fontEdits } from '../editor/fonts.js'
import { sheetOf, TOKENS_SHEET } from '../editor/sheets.js'
import { tokensEdit } from '../editor/tokens.js'

export interface OutdatedScreen {
  readonly designId: DesignId
  readonly designName: string
  readonly screen: DesignScreen
}

export const isOutdated = (
  { components, tokenSameSince }: DesignLibrary,
  { componentId, revision }: DesignLibraryUse,
): boolean =>
  componentId === null
    ? revision < tokenSameSince
    : components.some(component => component.id === componentId && revision < component.revision)

/** The screens these uses are on, with their names, in the order of the designs. */
export const readOutdated = Effect.fnUntraced(function* (uses: readonly DesignLibraryUse[]) {
  const rpc = yield* ApplicationClient
  const designIds = [...new Set(uses.map(({ designId }) => designId))]
  const screenIds = new Set(uses.map(({ screenId }) => screenId))
  const designs = yield* Effect.forEach(designIds, designId => rpc('design:read', { designId }), { concurrency: 4 })
  return designs.flatMap(({ design, screens }) =>
    screens
      .filter(({ id }) => screenIds.has(id))
      .map((screen): OutdatedScreen => ({ designId: design.id, designName: design.name, screen })),
  )
})

/** The HTML of a screen as it is, and as it would be with what the library has now. */
export const readUpdated = Effect.fnUntraced(function* (
  library: DesignLibrary,
  { id, version }: Pick<DesignScreen, 'id' | 'version'>,
) {
  const rpc = yield* ApplicationClient
  const before = yield* rpc('design:html', { screenId: id, version })
  const document = openDocument(before)
  const refs = refsIn(document)
  const newest = library.components
    .filter(component => refs.some(({ componentId }) => componentId === component.id))
    .map(component => ({ componentId: component.id, revision: component.revision }))
  const contents = new Map(
    (yield* Effect.forEach(
      [...new Map([...refs, ...newest].map(ref => [componentMark(ref), ref])).values()],
      ref =>
        rpc('design:component', ref).pipe(
          Effect.map(content => [[componentMark(ref), content] as const]),
          // A deleted component leaves its instances as they are.
          Effect.catchIf(
            cause => cause instanceof DesignRpcError && cause.code === 'not-found',
            () => Effect.succeed([]),
          ),
        ),
      { concurrency: 8 },
    )).flat(),
  )
  const latest = new Map(
    newest.flatMap(ref => {
      const content = contents.get(componentMark(ref))
      return content ? [[ref.componentId, { revision: ref.revision, content }] as const] : []
    }),
  )
  const edits = updateEdits(document, latest, contents)
  applyEdits(document, edits)
  applyEdits(
    document,
    sheetOf(document, TOKENS_SHEET)
      ? [tokensEdit(library)]
      : fontEdits(library, document, edits.map(addedBy).join('\n')),
  )
  return { before, after: serializeDocument(document) }
})

const isConflict = (cause: unknown): boolean => cause instanceof DesignRpcError && cause.code === 'conflict'

/** Writes a new version of each screen. Returns how many could not be updated. */
export const updateScreens = Effect.fnUntraced(function* (
  library: DesignLibrary,
  screens: readonly Pick<OutdatedScreen, 'designId' | 'screen'>[],
) {
  const rpc = yield* ApplicationClient
  const updateOne = Effect.fnUntraced(function* (designId: DesignId, newest: DesignScreen) {
    const { after } = yield* readUpdated(library, newest)
    yield* rpc('design:apply', {
      designId,
      operations: [
        {
          _tag: 'writeScreen',
          screenId: newest.id,
          baseVersion: newest.version,
          html: after,
          summary: 'Updated components and tokens',
          replacesBase: false,
        },
      ],
    })
  })
  const updateNewest = Effect.fnUntraced(function* (designId: DesignId, screenId: DesignScreen['id']) {
    const newest = (yield* rpc('design:read', { designId })).screens.find(({ id }) => id === screenId)
    if (newest) yield* updateOne(designId, newest)
  })
  const failed = yield* Effect.forEach(
    screens,
    ({ designId, screen }) =>
      updateOne(designId, screen).pipe(
        // Someone wrote it since the list was read.
        Effect.catchIf(isConflict, () =>
          updateNewest(designId, screen.id).pipe(Effect.retry({ times: 3, while: isConflict })),
        ),
        Effect.as(0),
        Effect.catchCause(() => Effect.succeed(1)),
      ),
    { concurrency: 3 },
  )
  return failed.reduce<number>((sum, one) => sum + one, 0)
})
