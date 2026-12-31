import { DesignRpcError } from '@watchtower/shared/rpc/design'
import {
  componentMark,
  type DesignComponentContent,
  type DesignComponentRef,
  type DesignLibrary,
  libraryUsesOf,
} from '@watchtower/shared/schemas/design-library'
import * as Effect from 'effect/Effect'

import { ApplicationClient } from '@/renderer/platform/lib/application-rpc.js'

import type { Contents } from '../editor/component-revision.js'

/** The components that one holds in its HTML. */
export const refsOfHtml = (html: string): readonly DesignComponentRef[] =>
  libraryUsesOf(html).flatMap(({ componentId, revision }) => (componentId === null ? [] : [{ componentId, revision }]))

/** A revision never changes, so what was read for one screen serves the next. */
export type ReadContents = Map<string, DesignComponentContent>

/**
 * Reads revisions, and the newest one of each when `library` is given, with all that they hold in turn. A revision that
 * is gone is left out.
 */
export const readContents = Effect.fnUntraced(function* (
  refs: readonly DesignComponentRef[],
  { library, read = new Map() }: { readonly library?: DesignLibrary; readonly read?: ReadContents } = {},
) {
  const rpc = yield* ApplicationClient
  const asked = new Map<string, DesignComponentRef>()
  const add = (ref: DesignComponentRef) => {
    asked.set(componentMark(ref), ref)
    const newest = library?.components.find(({ id }) => id === ref.componentId)
    if (newest) asked.set(componentMark({ ...ref, revision: newest.revision }), { ...ref, revision: newest.revision })
  }
  refs.forEach(add)
  const done = new Set<string>()
  const waiting = () => [...asked].filter(([mark]) => !done.has(mark))
  for (let next = waiting(); next.length > 0; next = waiting()) {
    yield* Effect.forEach(
      next,
      ([mark, ref]) =>
        Effect.gen(function* () {
          done.add(mark)
          const content =
            read.get(mark) ??
            (yield* rpc('design:component', ref).pipe(
              Effect.catchIf(
                cause => cause instanceof DesignRpcError && cause.code === 'not-found',
                () => Effect.succeed(null),
              ),
            ))
          if (!content) return
          read.set(mark, content)
          refsOfHtml(content.html).forEach(add)
        }),
      { concurrency: 8, discard: true },
    )
  }
  return read as Contents
})
