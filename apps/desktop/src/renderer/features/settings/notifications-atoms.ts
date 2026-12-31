import * as Effect from 'effect/Effect'
import * as Atom from 'effect/reactivity/Atom'

import { isolatedCommand } from '@/renderer/platform/atoms/rpc-command.js'
import { pushState, setPush } from '@/renderer/platform/lib/push.js'

export const notificationsAtom = Atom.make(pushState)

const FAILED = "Notifications couldn't be changed. Check the connection and try again."

export const setNotificationsCommand = isolatedCommand(() =>
  Atom.fn<boolean>()((on, get) =>
    setPush(on).pipe(
      Effect.match({
        onSuccess: () => ({ ok: true }) as const,
        onFailure: () => ({ ok: false, message: FAILED }) as const,
      }),
      Effect.tap(() => Effect.sync(() => get.registry.refresh(notificationsAtom))),
    ),
  ),
)
