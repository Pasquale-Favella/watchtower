import { RegistryContext, useAtomValue } from '@effect/atom-react'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { useContext } from 'react'

import { notificationsAtom, setNotificationsCommand } from './notifications-atoms.js'

export function useNotifications() {
  const registry = useContext(RegistryContext)
  const result = useAtomValue(notificationsAtom)
  return {
    /** Null until it is known, or when the server does not answer. */
    state: AsyncResult.isSuccess(result) ? result.value : null,
    changing: useAtomValue(setNotificationsCommand.inFlightAtom) > 0,
    set: (on: boolean) => setNotificationsCommand.run(registry, on),
  }
}
