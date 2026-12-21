import type * as Inspection from '@watchtower/shared/schemas/checkout-inspection'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import type * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'

import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc.js'
import { runtime as windowRuntime } from '@/renderer/platform/renderer-runtime.js'

import { CHECKOUT_INSPECTION_KEY, checkoutInspectionKey } from './checkout-refresh-atoms.js'

const runtime = ApplicationClient.runtime.factory(get =>
  Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer),
)
type RuntimeServices = typeof runtime extends Atom.AtomRuntime<infer R, unknown> ? R : never

export type CheckoutReadAtom<A> = Atom.Atom<AsyncResult.AsyncResult<A, unknown>>

/**
 * One read per request, keyed by the request's JSON. It rereads whenever its checkout (or every checkout) is refreshed,
 * and a reread keeps the previous value on screen.
 */
function checkoutReads<Request extends Inspection.CheckoutScope, A, E>(
  read: (request: Request) => Effect.Effect<A, E, RuntimeServices>,
): (key: string) => CheckoutReadAtom<A> {
  return Atom.family((key: string): CheckoutReadAtom<A> => {
    const request = JSON.parse(key) as Request
    return windowRuntime.withReactivity([CHECKOUT_INSPECTION_KEY, checkoutInspectionKey(request)])(
      runtime.atom(read(request)),
    )
  })
}

export const checkoutDiffPreviewQueryAtom = checkoutReads((request: Inspection.DiffPreviewRequest) =>
  Effect.flatMap(ApplicationClient, client => client('checkout:diffPreview', request)),
)
export const checkoutFilePatchQueryAtom = checkoutReads((request: Inspection.FilePatchRequest) =>
  Effect.flatMap(ApplicationClient, client => client('checkout:filePatch', request)),
)
export const checkoutBranchesQueryAtom = checkoutReads((request: Inspection.CheckoutScope) =>
  Effect.flatMap(ApplicationClient, client => client('checkout:branches', request)),
)
export const checkoutCommitsQueryAtom = checkoutReads((request: Inspection.CheckoutScope) =>
  Effect.flatMap(ApplicationClient, client => client('checkout:commits', request)),
)
export const checkoutDirectoryQueryAtom = checkoutReads((request: Inspection.ListEntriesRequest) =>
  Effect.flatMap(ApplicationClient, client => client('checkout:listEntries', request)),
)

/** Each request owns its command so parallel file and directory reads cannot replace each other. */
export const checkoutFilePatchAtom = () =>
  runtime.fn<Inspection.FilePatchRequest>()(request =>
    Effect.flatMap(ApplicationClient, client => client('checkout:filePatch', request)),
  )

export const checkoutListEntriesAtom = () =>
  runtime.fn<Inspection.ListEntriesRequest>()(request =>
    Effect.flatMap(ApplicationClient, client => client('checkout:listEntries', request)),
  )

export const checkoutReadFileAtom = () =>
  runtime.fn<Inspection.ReadFileRequest>()(request =>
    Effect.flatMap(ApplicationClient, client => client('checkout:readFile', request)),
  )
