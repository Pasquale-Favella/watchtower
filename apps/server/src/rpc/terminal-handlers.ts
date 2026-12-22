import { TerminalHost, TerminalHostError } from '@watchtower/core/ports/terminal-host'
import { rpcBoundary } from '@watchtower/infrastructure/rpc/rpc-boundary'
import { TerminalRpcError, TerminalRpcGroup } from '@watchtower/shared/rpc/terminal'
import {
  type DraftTerminalTarget,
  TERMINAL_DEFAULT_COLS,
  TERMINAL_DEFAULT_ROWS,
  type TerminalId,
  type TerminalOwnerRequest,
  terminalRequestTarget,
  terminalTargetPayload,
} from '@watchtower/shared/schemas/terminal'
import type { TaskId, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'

const isTerminalHostError = Schema.is(TerminalHostError)

const isTerminalRpcError = Schema.is(TerminalRpcError)

const failure = (code: TerminalRpcError['code']) => TerminalRpcError.of(code)

/** Maps host and resolver failures onto fixed messages. A failure's cause stays in the server; its log has a code only. */
const boundary = {
  op: 'rpc.terminal',
  expected: (error: unknown) => {
    if (isTerminalRpcError(error)) return error
    if (isTerminalHostError(error)) return failure(error.reason)
    return undefined
  },
  unexpected: () => failure('failed'),
}
const safe = rpcBoundary({ ...boundary, interrupted: () => failure('failed') }).effect
/** An attach stream ends by interruption when its caller detaches, so interruption propagates. */
const safeStream = rpcBoundary(boundary).stream

export interface TerminalHandlerOptions<R = never> {
  /** Resolves the Task's checkout on the server. The renderer never supplies a working directory. */
  readonly resolveDraftCwd?: ((target: DraftTerminalTarget) => Effect.Effect<string, TerminalRpcError, R>) | undefined
  readonly resolveTaskCwd: (
    taskId: TaskId,
    checkoutId?: WorkspaceCheckoutId,
  ) => Effect.Effect<string, TerminalRpcError, R>
}

/** Built per authenticated app connection; the TerminalHost behind it is application-lifetime. */
export function terminalHandlers<R = never>(options: TerminalHandlerOptions<R>) {
  return Layer.unwrap(
    Effect.gen(function* () {
      const host = yield* TerminalHost
      const resolveCwd = (request: TerminalOwnerRequest) => {
        const target = terminalRequestTarget(request)
        if (target.kind === 'task') return options.resolveTaskCwd(target.taskId)
        return options.resolveDraftCwd ? options.resolveDraftCwd(target) : Effect.fail(failure('cwd-unavailable'))
      }
      const spawnRequest = (
        request: TerminalOwnerRequest & {
          readonly terminalId: TerminalId
          readonly cols?: number | undefined
          readonly rows?: number | undefined
        },
      ) =>
        Effect.map(resolveCwd(request), cwd => ({
          ...terminalTargetPayload(terminalRequestTarget(request)),
          terminalId: request.terminalId,
          cwd,
          cols: request.cols ?? TERMINAL_DEFAULT_COLS,
          rows: request.rows ?? TERMINAL_DEFAULT_ROWS,
        }))

      return TerminalRpcGroup.toLayer({
        'terminal:open': request => safe(Effect.flatMap(spawnRequest(request), host.open)),
        'terminal:restart': request => safe(Effect.flatMap(spawnRequest(request), host.restart)),
        'terminal:attach': request => safeStream(host.attach(terminalRequestTarget(request), request.terminalId)),
        'terminal:write': request => safe(host.write(terminalRequestTarget(request), request.terminalId, request.data)),
        'terminal:resize': request =>
          safe(host.resize(terminalRequestTarget(request), request.terminalId, request.cols, request.rows)),
        'terminal:close': request => safe(host.close(terminalRequestTarget(request), request.terminalId)),
        'terminal:list': request =>
          safe(Effect.map(host.list(terminalRequestTarget(request)), items => ({ items: [...items] }))),
        'terminal:adoptDraft': ({ draft, taskId, checkoutId }) =>
          safe(Effect.flatMap(options.resolveTaskCwd(taskId, checkoutId), cwd => host.adoptDraft(draft, taskId, cwd))),
      })
    }),
  )
}
