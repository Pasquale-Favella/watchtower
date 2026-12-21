import { CheckoutInspection, CheckoutInspectionError } from '@watchtower/core/ports/checkout-inspection'
import { CheckoutInspectionRpcError, CheckoutInspectionRpcGroup } from '@watchtower/shared/rpc/checkout-inspection'
import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'

import { rpcBoundary } from '@/platform/electron/main/rpc/rpc-boundary.js'

const isCheckoutInspectionError = Schema.is(CheckoutInspectionError)

const isCheckoutInspectionRpcError = Schema.is(CheckoutInspectionRpcError)

const failure = (code: CheckoutInspectionRpcError['code']) => CheckoutInspectionRpcError.of(code)

/** Core diagnostics stay in the operational log. Only fixed messages cross the RPC boundary. */
const safe = rpcBoundary({
  op: 'rpc.checkout-inspection',
  expected: (error: unknown) => {
    if (isCheckoutInspectionRpcError(error)) return error
    if (isCheckoutInspectionError(error)) return failure(error.code)
    return undefined
  },
  unexpected: () => failure('failed'),
  interrupted: () => failure('failed'),
}).effect

export interface CheckoutInspectionHandlerOptions<R = never> {
  /**
   * Maps a Project and optional checkout to its canonical path. The renderer never supplies a filesystem path.
   * The resolver may require the workspace store, which the composition root already provides.
   */
  readonly resolveCheckoutPath: (
    request: CheckoutScope,
  ) => Effect.Effect<{ path: string; directory: boolean }, CheckoutInspectionRpcError, R>
}

/** Checkout review and text editing handlers. They require the CheckoutInspection service from the caller's runtime. */
export function checkoutInspectionHandlers<R = never>(options: CheckoutInspectionHandlerOptions<R>) {
  return Layer.unwrap(
    Effect.gen(function* () {
      const inspection = yield* CheckoutInspection
      const checkout = <A>(
        request: CheckoutScope,
        use: (root: string, directory: boolean) => Effect.Effect<A, CheckoutInspectionError>,
      ) =>
        safe(options.resolveCheckoutPath(request).pipe(Effect.flatMap(({ path, directory }) => use(path, directory))))
      return CheckoutInspectionRpcGroup.toLayer({
        'checkout:diffPreview': request => checkout(request, root => inspection.diffPreview(root, request.source)),
        'checkout:filePatch': request =>
          checkout(request, root =>
            inspection.filePatch(root, {
              source: request.source,
              path: request.path,
              previousPath: request.previousPath,
              includeContents: request.includeContents,
              contextLines: request.contextLines,
            }),
          ),
        'checkout:branches': request => checkout(request, root => inspection.branches(root)),
        'checkout:commits': request => checkout(request, root => inspection.commits(root)),
        'checkout:listEntries': request =>
          checkout(request, (root, directory) => inspection.listEntries(root, request.path, { ...request, directory })),
        'checkout:readFile': request =>
          checkout(request, (root, directory) => inspection.readFile(root, request.path, { ...request, directory })),
        'checkout:writeFile': request =>
          checkout(request, (root, directory) => inspection.writeFile(root, { ...request, directory })),
      })
    }),
  )
}
