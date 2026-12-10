import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'

import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc.js'
import type { CheckoutScope, FileContent } from '@/shared/schemas/checkout-inspection.js'

const runtime = ApplicationClient.runtime.factory(get =>
  Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer),
)

type FileKeyParts = readonly [CheckoutScope['projectId'], NonNullable<CheckoutScope['checkoutId']> | null, string]

/** One file of one checkout, as a canonical family key. */
export function checkoutFileKey(scope: CheckoutScope, path: string): string {
  return JSON.stringify([scope.projectId, scope.checkoutId ?? null, path] satisfies FileKeyParts)
}

/** One read of one file, made for one inspection revision. */
export function checkoutFileReadKey(scope: CheckoutScope, path: string, revision: number): string {
  return JSON.stringify([checkoutFileKey(scope, path), revision])
}

export function parseCheckoutFileKey(key: string): { readonly scope: CheckoutScope; readonly path: string } {
  const [projectId, checkoutId, path] = JSON.parse(key) as FileKeyParts
  return { scope: { projectId, ...(checkoutId ? { checkoutId } : {}) }, path }
}

export type CheckoutFileRead = Exit.Exit<FileContent, unknown>

/**
 * The last settled read of each file, whichever revision or panel made it. A new revision shows it until its
 * own read settles, and the file's edit session receives every read through it.
 */
export const lastCheckoutFileReadAtom = Atom.family<string, Atom.Writable<CheckoutFileRead | null>>(() =>
  Atom.make<CheckoutFileRead | null>(null),
)

/** One disk read per file and revision; a later revision is a new read, and each settled read becomes the last. */
export const checkoutFileReadAtom = Atom.family((readKey: string) => {
  const [fileKey] = JSON.parse(readKey) as readonly [string, number]
  const { scope, path } = parseCheckoutFileKey(fileKey)
  return runtime.atom(get =>
    Effect.flatMap(ApplicationClient, client =>
      client('checkout:readFile', { ...scope, path, includeIgnored: true }),
    ).pipe(
      Effect.onExit(exit =>
        Exit.hasInterrupts(exit) ? Effect.void : Effect.sync(() => get.set(lastCheckoutFileReadAtom(fileKey), exit)),
      ),
    ),
  )
})
