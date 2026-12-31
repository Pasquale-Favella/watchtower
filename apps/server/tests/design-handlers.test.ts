import { WorkspaceDesigns } from '@watchtower/core/application/commands/designs'
import { DesignFileError, DesignFiles } from '@watchtower/infrastructure/workspace/design-files'
import { DesignRpcGroup } from '@watchtower/shared/rpc/design'
import type { DesignDetail } from '@watchtower/shared/schemas/design'
import { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { ChildProcessSpawner } from 'effect/process'
import * as RpcTest from 'effect/rpc/RpcTest'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'

import { designHandlers } from '../src/rpc/design-handlers.js'
import { DesignScreens } from '../src/transport/design-screens.js'
import { DesignThumbnails } from '../src/workspace/design-thumbnails.js'
import { WorkspaceHost, type WorkspaceHostStatus } from '../src/workspace/host.js'

const designId = 'd-1' as never
const screenId = 's-1' as never
const at = '2026-12-30T10:00:00.000Z'
const detail: DesignDetail = {
  design: { id: designId, projectId: 'p-1' as never, name: 'Checkout', createdAt: at, updatedAt: at },
  pages: [{ id: 'page-1' as never, name: 'Page 1' }],
  screens: [],
}
const rename = { designId, operations: [{ _tag: 'renameDesign', name: 'Cart' }] } as const

const withHandlers = (
  designs: Partial<WorkspaceDesigns['Service']>,
  request: DesignThumbnails['Service']['request'],
  files: Partial<DesignFiles['Service']> = {},
) =>
  designHandlers.pipe(
    Layer.provide(Layer.mock(WorkspaceDesigns, { changes: Stream.empty, ...designs })),
    Layer.provide(Layer.mock(DesignThumbnails, { request })),
    Layer.provide(Layer.mock(DesignFiles, files)),
    Layer.provide(Layer.mock(DesignScreens, { url: Effect.succeed('http://127.0.0.1:4000/design/secret') })),
    Layer.provide(
      Layer.effect(
        WorkspaceHost,
        Effect.gen(function* () {
          return WorkspaceHost.of({
            ensureOpen: Effect.void,
            store: {} as WorkspaceHost['Service']['store'],
            withExecution: () => Effect.die('unused'),
            eventHighWatermark: yield* SubscriptionRef.make(0),
            finishedRuns: yield* SubscriptionRef.make(0),
            deadOutboxEntries: yield* SubscriptionRef.make(0),
            status: yield* SubscriptionRef.make<WorkspaceHostStatus>({ state: 'ready', ownerEpoch: undefined }),
          })
        }),
      ),
    ),
    Layer.provideMerge(Layer.mock(ChildProcessSpawner.ChildProcessSpawner, {})),
  )

describe('design RPC handlers', () => {
  it.effect('writes every change from the renderer as the user', () => {
    const authors: string[] = []
    return Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(DesignRpcGroup)
      yield* client['design:apply'](rename)
      expect(authors).toEqual(['user'])
    }).pipe(
      Effect.provide(
        withHandlers(
          {
            apply: ({ author }) =>
              Effect.sync(() => {
                authors.push(author._tag)
                return detail
              }),
          },
          () => Effect.void,
        ),
      ),
    )
  })

  it.effect.each([
    ['not-found', 'not-found'],
    ['stale-request', 'conflict'],
    ['admission-conflict', 'full'],
    ['invalid-data', 'invalid-request'],
    ['database-unavailable', 'unavailable'],
  ] as const)('reports a store failure %s as %s', ([code, expected]) =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(DesignRpcGroup)
      expect(yield* Effect.flip(client['design:apply'](rename))).toMatchObject({ code: expected })
    }).pipe(
      Effect.provide(
        withHandlers(
          { apply: () => Effect.fail(new WorkspaceStoreError({ code, message: 'Failed' })) },
          () => Effect.void,
        ),
      ),
    ),
  )

  it.effect.each([
    ['unsupported', 'unsupported-file'],
    ['io', 'unavailable'],
  ] as const)('reports a file failure %s as %s', ([code, expected]) =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(DesignRpcGroup)
      expect(yield* Effect.flip(client['design:addFile']({ data: 'AAAA' }))).toMatchObject({ code: expected })
    }).pipe(
      Effect.provide(withHandlers({}, () => Effect.void, { add: () => Effect.fail(new DesignFileError({ code })) })),
    ),
  )

  it.effect('passes the screens to draw first', () => {
    const asked: unknown[] = []
    return Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(DesignRpcGroup)
      yield* client['design:drawFirst']({ designId, screenIds: [screenId] })
      expect(asked).toEqual([[designId, [screenId]]])
    }).pipe(Effect.provide(withHandlers({}, (...request) => Effect.sync(() => void asked.push(request)))))
  })
})
