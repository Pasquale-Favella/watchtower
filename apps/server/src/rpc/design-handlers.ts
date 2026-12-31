import { WorkspaceDesigns } from '@watchtower/core/application/commands/designs'
import { rpcBoundary } from '@watchtower/infrastructure/rpc/rpc-boundary'
import { DesignFileError, DesignFiles } from '@watchtower/infrastructure/workspace/design-files'
import { type DesignChange, DesignRpcError, DesignRpcGroup } from '@watchtower/shared/rpc/design'
import { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'

import { DesignScreens } from '../transport/design-screens.js'
import { DesignThumbnails } from '../workspace/design-thumbnails.js'
import { WorkspaceHost } from '../workspace/host.js'

const isStoreError = Schema.is(WorkspaceStoreError)
const isFileError = Schema.is(DesignFileError)
const unavailable = () => DesignRpcError.of('unavailable')

const fromStore = ({ code }: WorkspaceStoreError): DesignRpcError => {
  switch (code) {
    case 'not-found':
      return DesignRpcError.of('not-found')
    case 'stale-request':
      return DesignRpcError.of('conflict')
    case 'admission-conflict':
      return DesignRpcError.of('full')
    case 'command-conflict':
    case 'invalid-data':
    case 'invalid-transition':
    case 'membership-conflict':
      return DesignRpcError.of('invalid-request')
    default:
      return unavailable()
  }
}

const fromFiles = ({ code }: DesignFileError): DesignRpcError =>
  DesignRpcError.of(code === 'unsupported' ? 'unsupported-file' : 'unavailable')

const boundary = rpcBoundary({
  op: 'rpc.design',
  expected: (error: unknown) =>
    isStoreError(error) ? fromStore(error) : isFileError(error) ? fromFiles(error) : undefined,
  unexpected: unavailable,
  interrupted: unavailable,
})

const REFRESH_ALL: DesignChange = { projectId: null, designId: null }

export const designHandlers = Layer.unwrap(
  Effect.gen(function* () {
    const designs = yield* WorkspaceDesigns
    const host = yield* WorkspaceHost
    const screens = yield* DesignScreens
    const thumbnails = yield* DesignThumbnails
    const files = yield* DesignFiles
    const ready = <A, E, R>(effect: Effect.Effect<A, E, R>) => boundary.effect(Effect.andThen(host.ensureOpen, effect))
    const withScreens = <A extends object, E, R>(effect: Effect.Effect<A, E, R>) =>
      ready(Effect.zipWith(screens.url, effect, (screensUrl, value) => ({ screensUrl, ...value })))
    return DesignRpcGroup.toLayer({
      'design:list': ({ projectId }) =>
        withScreens(Effect.map(designs.list(projectId), summaries => ({ designs: summaries }))),
      'design:read': ({ designId }) =>
        withScreens(Effect.tap(designs.read(designId), () => thumbnails.request(designId))),
      'design:drawFirst': ({ designId, screenIds }) => ready(thumbnails.request(designId, screenIds)),
      'design:create': request => withScreens(designs.create(request)),
      'design:apply': request => withScreens(designs.apply({ ...request, author: { _tag: 'user' } })),
      'design:delete': ({ designId }) => ready(designs.remove(designId)),
      'design:versions': ({ screenId }) => ready(designs.versions(screenId)),
      'design:html': ref => ready(designs.html(ref)),
      'design:library': ({ projectId }) => withScreens(designs.library(projectId)),
      'design:libraryUses': ({ projectId }) => ready(designs.libraryUses(projectId)),
      'design:component': ref => ready(designs.component(ref)),
      'design:applyLibrary': request => withScreens(designs.applyLibrary({ ...request, author: { _tag: 'user' } })),
      'design:addFile': ({ data }) => boundary.effect(files.add(Buffer.from(data, 'base64'))),
      'design:changes': () => boundary.stream(Stream.concat(Stream.succeed(REFRESH_ALL), designs.changes)),
    })
  }),
)
