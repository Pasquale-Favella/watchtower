import { WorkspacePullRequestError, WorkspacePullRequests } from '@watchtower/core/ports/workspace-pull-requests'
import { rpcBoundary } from '@watchtower/infrastructure/rpc/rpc-boundary'
import {
  WorkspacePullRequestRpcError,
  WorkspacePullRequestRpcGroup,
} from '@watchtower/shared/rpc/workspace-pull-requests'
import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'

const isWorkspacePullRequestError = Schema.is(WorkspacePullRequestError)

const isWorkspacePullRequestRpcError = Schema.is(WorkspacePullRequestRpcError)

const failure = (code: WorkspacePullRequestRpcError['code']) => WorkspacePullRequestRpcError.of(code)

const safe = rpcBoundary({
  op: 'rpc.pull-requests',
  expected: (error: unknown) => {
    if (isWorkspacePullRequestRpcError(error)) return error
    if (isWorkspacePullRequestError(error)) return failure(error.code)
    return undefined
  },
  unexpected: () => failure('failed'),
  interrupted: () => failure('failed'),
}).effect

export interface WorkspacePullRequestHandlerOptions<R = never> {
  readonly resolveCheckoutPath: (scope: CheckoutScope) => Effect.Effect<string, WorkspacePullRequestRpcError, R>
}

export function workspacePullRequestHandlers<R = never>(options: WorkspacePullRequestHandlerOptions<R>) {
  return Layer.unwrap(
    Effect.gen(function* () {
      const service = yield* WorkspacePullRequests
      const checkout = <A>(
        request: CheckoutScope,
        use: (root: string) => Effect.Effect<A, WorkspacePullRequestError>,
      ) => safe(options.resolveCheckoutPath(request).pipe(Effect.flatMap(use)))
      return WorkspacePullRequestRpcGroup.toLayer({
        'pull-requests:list': request => checkout(request, root => service.list(root, request)),
        'pull-requests:detail': request => checkout(request, root => service.detail(root, request.number)),
        'pull-requests:byUrl': request => safe(service.byUrl(request.url)),
        'pull-requests:checks': request => checkout(request, root => service.checks(root, request.number)),
        'pull-requests:diff': request => checkout(request, root => service.diff(root, request.number, request.path)),
        'pull-requests:threads': request =>
          checkout(request, root => service.threads(root, request.number, request.cursor)),
        'pull-requests:comment': request => checkout(request, root => service.comment(root, request)),
        'pull-requests:review': request => checkout(request, root => service.review(root, request)),
        'pull-requests:reply': request => checkout(request, root => service.reply(root, request)),
        'pull-requests:resolveThread': request => checkout(request, root => service.resolveThread(root, request)),
        'pull-requests:action': request => checkout(request, root => service.action(root, request)),
        'pull-requests:update': request => checkout(request, root => service.update(root, request)),
        'pull-requests:create': request => checkout(request, root => service.create(root, request)),
      })
    }),
  )
}
