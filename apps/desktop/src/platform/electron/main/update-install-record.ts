import { writeFileAtomic } from '@watchtower/infrastructure/filesystem/atomic-write'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Schema from 'effect/Schema'

/** An installer may still be running this long after it was started, so its outcome is not judged earlier. */
export const INSTALL_GRACE = Duration.minutes(5)

/** Written just before the app closes to install an update, so the next start can tell whether it was applied. */
const installRecordSchema = Schema.Struct({
  fromVersion: Schema.String,
  targetVersion: Schema.String,
  /** Epoch milliseconds. */
  startedAt: Schema.Number,
})
export type InstallRecord = Schema.Schema.Type<typeof installRecordSchema>

const installRecordJsonSchema = Schema.fromJsonString(installRecordSchema)
const decodeInstallRecordJson = Schema.decodeUnknownEffect(installRecordJsonSchema)
const encodeInstallRecordJson = Schema.encodeEffect(installRecordJsonSchema)

/** The record of an install that left the version unchanged. A missing or unreadable file counts as no record. */
export const readInstallRecord = Effect.fn('readInstallRecord')(function* (path: string, currentVersion: string) {
  const fs = yield* FileSystem.FileSystem
  const record = yield* fs.readFileString(path).pipe(
    Effect.flatMap(decodeInstallRecordJson),
    Effect.orElseSucceed(() => null),
  )
  if (record === null || record.fromVersion === currentVersion) return record
  yield* Effect.ignore(fs.remove(path))
  return null
})

export const writeInstallRecord = Effect.fn('writeInstallRecord')(function* (path: string, record: InstallRecord) {
  yield* writeFileAtomic(path, yield* encodeInstallRecordJson(record))
})

/** Whether the recorded install of `version` has had its time and did not change the running version. */
export const installNotApplied = (record: InstallRecord | null, version: string, now: number): boolean =>
  record !== null && record.targetVersion === version && now - record.startedAt >= Duration.toMillis(INSTALL_GRACE)
