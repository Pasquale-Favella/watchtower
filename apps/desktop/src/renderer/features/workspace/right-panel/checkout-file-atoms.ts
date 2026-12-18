import type { CheckoutScope, FileContent } from '@watchtower/shared/schemas/checkout-inspection'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'

import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc.js'
import { runtime as windowRuntime } from '@/renderer/platform/renderer-runtime.js'

import { CHECKOUT_INSPECTION_KEY, checkoutInspectionKey } from './checkout-refresh-atoms.js'

const runtime = ApplicationClient.runtime.factory(get =>
  Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer),
)

type FileKeyParts = readonly [CheckoutScope['projectId'], NonNullable<CheckoutScope['checkoutId']> | null, string]

/** One file of one checkout, as a canonical family key. */
export function checkoutFileKey(scope: CheckoutScope, path: string): string {
  return JSON.stringify([scope.projectId, scope.checkoutId ?? null, path] satisfies FileKeyParts)
}

export function parseCheckoutFileKey(key: string): { readonly scope: CheckoutScope; readonly path: string } {
  const [projectId, checkoutId, path] = JSON.parse(key) as FileKeyParts
  return { scope: { projectId, ...(checkoutId ? { checkoutId } : {}) }, path }
}

export type CheckoutFileRead = Exit.Exit<FileContent, unknown>

/**
 * The last settled read of each file, whichever panel made it. A remounted file shows it until its own read settles,
 * and the file's edit session receives every read through it.
 */
export const lastCheckoutFileReadAtom = Atom.family<string, Atom.Writable<CheckoutFileRead | null>>(() =>
  Atom.make<CheckoutFileRead | null>(null),
)

/**
 * One disk read per file; it rereads whenever its checkout (or every checkout) is refreshed, keeping the previous read
 * on screen meanwhile, and each settled read becomes the last.
 */
export const checkoutFileReadAtom = Atom.family((fileKey: string) => {
  const { scope, path } = parseCheckoutFileKey(fileKey)
  return windowRuntime.withReactivity([CHECKOUT_INSPECTION_KEY, checkoutInspectionKey(scope)])(
    runtime.atom(get =>
      Effect.flatMap(ApplicationClient, client =>
        client('checkout:readFile', { ...scope, path, includeIgnored: true }),
      ).pipe(
        Effect.onExit(exit =>
          Exit.hasInterrupts(exit) ? Effect.void : Effect.sync(() => get.set(lastCheckoutFileReadAtom(fileKey), exit)),
        ),
      ),
    ),
  )
})
