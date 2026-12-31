import { DesignRpcError } from '@watchtower/shared/rpc/design'
import type { DesignId, DesignScreen } from '@watchtower/shared/schemas/design'
import type { DesignLibrary, DesignLibraryUse } from '@watchtower/shared/schemas/design-library'
import * as Effect from 'effect/Effect'

import { ApplicationClient } from '@/renderer/platform/lib/application-rpc.js'

import { latestIn, refsIn, updateEdits } from '../editor/component-revision.js'
import { KEY, openDocument, serializeDocument } from '../editor/document.js'
import { addedBy, applyEdits } from '../editor/edits.js'
import { libraryEdits } from '../editor/library-edits.js'
import { sheetOf, TOKENS_SHEET } from '../editor/sheets.js'
import { tokensEdit } from '../editor/tokens.js'
import { type ReadContents, readContents } from './component-contents.js'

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
  read?: ReadContents,
) {
  const rpc = yield* ApplicationClient
  const document = openDocument(yield* rpc('design:html', { screenId: id, version }))
  const before = serializeDocument(document)
  const contents = yield* readContents(refsIn(document), { library, read })
  const edits = updateEdits(document, latestIn(library, contents), contents)
  applyEdits(document, edits)
  applyEdits(
    document,
    sheetOf(document, TOKENS_SHEET)
      ? [tokensEdit(library)]
      : libraryEdits(library, document, edits.map(addedBy).join('\n')),
  )
  const changed = edits.flatMap(edit => (edit._tag === 'replace' ? [edit.key] : []))
  return { before, after: serializeDocument(document), changed }
})

/** Shows where the layers that an update replaces are, for a page that is only looked at. */
export const outlined = (html: string, keys: readonly string[]): string => {
  if (keys.length === 0) return html
  const layers = keys.map(key => `[${KEY}="${CSS.escape(key)}"]`).join()
  return `${html}<style>${layers}{outline:3px solid #0a84a8!important;outline-offset:3px!important}</style>`
}

const isConflict = (cause: unknown): boolean => cause instanceof DesignRpcError && cause.code === 'conflict'

/** Writes a new version of each screen. Returns how many could not be updated. */
export const updateScreens = Effect.fnUntraced(function* (
  library: DesignLibrary,
  screens: readonly Pick<OutdatedScreen, 'designId' | 'screen'>[],
  onDone: () => void = () => undefined,
) {
  const rpc = yield* ApplicationClient
  const read: ReadContents = new Map()
  const updateOne = Effect.fnUntraced(function* (designId: DesignId, newest: DesignScreen) {
    const { after } = yield* readUpdated(library, newest, read)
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
        Effect.tap(() => Effect.sync(onDone)),
      ),
    { concurrency: 3 },
  )
  return failed.reduce<number>((sum, one) => sum + one, 0)
})
