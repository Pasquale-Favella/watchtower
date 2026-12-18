import { checkoutEditorSchema } from '@watchtower/shared/rpc/checkout-navigation'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import * as Reactivity from 'effect/reactivity/Reactivity'
import * as Schema from 'effect/Schema'

import { persistedAtom } from '@/renderer/platform/atoms/persisted.js'
import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc.js'

const runtime = ApplicationClient.runtime.factory(get =>
  Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer),
)

/** Reactivity key of the installed-editor list. */
export const EXTERNAL_EDITORS_KEY = 'external-editors'

/** The code editors installed on this machine, as main last detected them. */
export const externalEditorsQueryAtom = ApplicationClient.query(
  'editors:list',
  { refresh: false },
  { serializationKey: EXTERNAL_EDITORS_KEY, reactivityKeys: [EXTERNAL_EDITORS_KEY], timeToLive: '10 minutes' },
)

/** Detects the installed editors again, then rereads the list. */
export const refreshExternalEditorsAtom = Atom.keepAlive(
  runtime.fn<undefined>()(() =>
    Effect.gen(function* () {
      const client = yield* ApplicationClient
      yield* client('editors:list', { refresh: true })
      yield* Reactivity.invalidate([EXTERNAL_EDITORS_KEY])
    }),
  ),
)

/** The editor the user last opened a file in; null until the first choice, when the first detected editor applies. */
export const preferredEditorAtom = persistedAtom(
  'watchtower.workspace.preferred-editor.v1',
  Schema.NullOr(checkoutEditorSchema),
  null,
)
