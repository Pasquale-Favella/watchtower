import { rpcBoundary } from '@watchtower/infrastructure/rpc/rpc-boundary'
import {
  workspacePreviewMessages,
  WorkspacePreviewRpcError,
  WorkspacePreviewRpcGroup,
} from '@watchtower/shared/rpc/workspace-preview'
import { type TaskId, taskIdSchema } from '@watchtower/shared/schemas/workspace'
import type { WorkspacePreviewState } from '@watchtower/shared/schemas/workspace-preview'
import * as Effect from 'effect/Effect'
import { identity } from 'effect/Function'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import type { WebContents } from 'electron'

import { workspacePreviewWindow } from '@/platform/electron/main/preview/electron-preview.js'
import type { WorkspacePreviewManager } from '@/platform/electron/main/preview/preview-manager.js'

const decodeTaskId = Schema.decodeUnknownEffect(taskIdSchema)

const isWorkspacePreviewRpcError = Schema.is(WorkspacePreviewRpcError)

const safe = rpcBoundary({
  op: 'rpc.preview',
  expected: (error: unknown) => (isWorkspacePreviewRpcError(error) ? error : undefined),
  unexpected: () => new WorkspacePreviewRpcError({ code: 'failed', message: workspacePreviewMessages.failed }),
}).effect
/** Runs one preview manager call; a thrown error crosses the boundary like any other failure. */
const attempt = <A>(run: () => A) => safe(Effect.try({ try: run, catch: identity }))
const attemptPromise = <A>(run: () => Promise<A>) => safe(Effect.tryPromise({ try: run, catch: identity }))

/** The Watchtower server knows the Tasks (ADR 0060): a preview tab binds only to one that exists. */
export type TaskExists = (taskId: TaskId) => Effect.Effect<boolean, unknown>

export function workspacePreviewHandlers(
  manager: WorkspacePreviewManager,
  sender: WebContents,
  taskExists: TaskExists,
) {
  const host = () => workspacePreviewWindow(manager, sender)
  return WorkspacePreviewRpcGroup.toLayer({
    'preview:pick': request => attemptPromise(() => manager.pick(host(), request)),
    'preview:cancelPick': request => attempt(() => manager.cancelPick(host(), request)),
    'preview:configure': request => attemptPromise(() => manager.configure(host(), request)),
    'preview:bind': request =>
      Effect.gen(function* () {
        const taskId = yield* decodeTaskId(request.taskId)
        if (!(yield* taskExists(taskId)))
          return yield* new WorkspacePreviewRpcError({ code: 'failed', message: workspacePreviewMessages.failed })
        yield* attempt(() => manager.bind(host(), request.ownerKey, taskId))
      }).pipe(safe),
    'preview:tabs': request => attempt(() => manager.list(host(), request.ownerKey)),
    'preview:tabEvents': request =>
      Stream.callback<readonly WorkspacePreviewState[], WorkspacePreviewRpcError>(
        queue =>
          Effect.acquireRelease(
            attempt(() =>
              manager.subscribeTabs(host(), request.ownerKey, tabs => {
                Queue.offerUnsafe(queue, tabs)
              }),
            ),
            unsubscribe => Effect.sync(unsubscribe),
          ),
        { bufferSize: 1, strategy: 'sliding' },
      ),
    'preview:capture': request => attemptPromise(() => manager.capture(host(), request)),
    'preview:focusApp': () => attempt(() => sender.focus()),
    'preview:open': request => attempt(() => manager.open(host(), request)),
    'preview:navigate': request => attempt(() => manager.navigate(host(), request)),
    'preview:command': request => attemptPromise(() => manager.command(host(), request)),
    'preview:layout': request =>
      attempt(() => {
        const zoom = sender.getZoomFactor()
        const bounds = request.bounds
        manager.layout(host(), {
          ...request,
          bounds: {
            x: bounds.x * zoom,
            y: bounds.y * zoom,
            width: bounds.width * zoom,
            height: bounds.height * zoom,
          },
        })
      }),
    'preview:close': request => attempt(() => manager.close(host(), request)),
    'preview:adopt': request => attempt(() => manager.adoptOwner(host(), request.ownerKey, request.nextOwnerKey)),
    'preview:events': request =>
      Stream.callback<WorkspacePreviewState, WorkspacePreviewRpcError>(
        queue =>
          Effect.acquireRelease(
            attempt(() =>
              manager.subscribe(host(), request, state => {
                Queue.offerUnsafe(queue, state)
              }),
            ),
            unsubscribe => Effect.sync(unsubscribe),
          ),
        { bufferSize: 1, strategy: 'sliding' },
      ),
  })
}
