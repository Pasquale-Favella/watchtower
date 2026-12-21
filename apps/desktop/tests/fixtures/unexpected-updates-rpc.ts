import * as Effect from 'effect/Effect'

import { updatesRpcHandlers } from '../../src/platform/electron/main/rpc/updates-handlers.js'

const unexpected = () => Effect.die(new Error('Unexpected updater request'))

/** The shell's updater handlers for application-group tests that never touch the updater. */
export const unexpectedUpdatesHandlers = updatesRpcHandlers({
  getUpdateStatus: unexpected,
  checkForUpdates: unexpected,
  downloadUpdate: unexpected,
  installUpdate: unexpected,
})
