import { parentPort, workerData } from 'node:worker_threads'

import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'

import { dbWorkerServerProgram } from './bootstrap.js'
import type { DbWorkerData } from './protocol.js'

if (!parentPort) throw new Error('db-worker must run on a worker thread')

Effect.runPromiseExit(dbWorkerServerProgram(workerData as DbWorkerData, Effect.runPromise)).then(exit => {
  if (exit._tag === 'Failure' && !Cause.hasInterruptsOnly(exit.cause)) {
    process.exitCode = 1
  }
  // The program has closed everything it owns. An aborted fetch can still hold its connection attempt open until the
  // attempt times out, which would keep this thread, and with it the quit, waiting.
  process.exit()
})
