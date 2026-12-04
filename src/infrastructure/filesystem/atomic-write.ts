import { randomBytes } from 'crypto'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as FileSystem from 'effect/FileSystem'
import * as PlatformError from 'effect/PlatformError'
import * as Predicate from 'effect/Predicate'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import { basename, dirname, join } from 'path'

import { mapPlatformCloseCause } from '@/infrastructure/platform/platform-file-errors.js'

export class AtomicWriteError extends Schema.TaggedError<AtomicWriteError>()('AtomicWriteError', {
  operation: Schema.Literals(['mkdir', 'open', 'write', 'sync', 'chmod', 'close', 'rename']),
  path: Schema.String,
  cause: Schema.Defect(),
}) {}

export type AtomicWriteOperation = AtomicWriteError['operation']

const errnoCode = (cause: unknown): string | undefined =>
  Predicate.hasProperty(cause, 'code') && Predicate.isString(cause.code) ? cause.code : undefined

/** The operating system's error code (`ENOENT`, `EACCES`, …) behind a failed atomic write, when there is one. */
export function atomicWriteErrorCode(error: AtomicWriteError): string | undefined {
  return PlatformError.isPlatformError(error.cause) ? errnoCode(error.cause.reason.cause) : undefined
}

export interface AtomicWriteOptions<E = never, R = never> {
  /** Permission bits for the file. Without it an existing file keeps its mode and a new one gets the platform default. */
  readonly mode?: number
  /** Creates the parent directory first. */
  readonly makeDirectory?: boolean
  /** Runs before and after each write step and before the rename; a failure abandons the write. */
  readonly checkpoint?: Effect.Effect<void, E, R>
  /** Runs just before the rename; `false` abandons the write and the result is `false`. */
  readonly commitIf?: Effect.Effect<boolean, E, R>
}

const transientRenameCodes = new Set(['EPERM', 'EBUSY', 'EACCES'])

/** Antivirus and search indexers briefly lock a freshly written file on Windows; those renames succeed when retried. */
export function isTransientRenameError(error: PlatformError.PlatformError): boolean {
  const { reason } = error
  if (reason._tag === 'Busy' || reason._tag === 'PermissionDenied') return true
  const code = errnoCode(reason.cause)
  return code !== undefined && transientRenameCodes.has(code)
}

const renameRetry = Schedule.exponential('10 millis')

const failWith = (operation: AtomicWriteOperation, path: string) => (cause: PlatformError.PlatformError) =>
  new AtomicWriteError({ operation, path, cause })

const existingMode = (fs: FileSystem.FileSystem, path: string) =>
  fs.stat(path).pipe(
    Effect.map(info => (info.type === 'File' ? info.mode & 0o7777 : undefined)),
    Effect.orElseSucceed(() => undefined),
  )

/**
 * Writes, syncs and closes the temporary file without interruption, so a file handle is never left open. An expected
 * close failure is a typed `close` error; after a checkpoint failure only the checkpoint's error is kept.
 */
function stage<E, R>(
  fs: FileSystem.FileSystem,
  temporary: string,
  bytes: Uint8Array,
  mode: number | undefined,
  checkpoint: Effect.Effect<void, E, R>,
): Effect.Effect<void, AtomicWriteError | E, R> {
  let operationExit: Exit.Exit<void, AtomicWriteError | E> | undefined
  let checkpointFailed = false
  const check = checkpoint.pipe(Effect.tapError(() => Effect.sync(() => (checkpointFailed = true))))
  return Effect.exit(
    Effect.uninterruptible(
      Effect.scoped(
        Effect.gen(function* () {
          const opened = yield* Effect.exit(
            fs.open(temporary, { flag: 'wx', mode: mode ?? 0o666 }).pipe(Effect.mapError(failWith('open', temporary))),
          )
          if (Exit.isFailure(opened)) {
            operationExit = opened
            return
          }
          operationExit = yield* Effect.exit(
            Effect.gen(function* () {
              yield* check
              yield* opened.value.writeAll(bytes).pipe(Effect.mapError(failWith('write', temporary)))
              yield* check
              yield* opened.value.sync.pipe(Effect.mapError(failWith('sync', temporary)))
              if (mode !== undefined)
                yield* fs.chmod(temporary, mode).pipe(Effect.mapError(failWith('chmod', temporary)))
              yield* check
            }),
          )
        }),
      ),
    ),
  ).pipe(
    Effect.flatMap(scopeExit => {
      const operationCause = operationExit && Exit.isFailure(operationExit) ? operationExit.cause : undefined
      if (Exit.isSuccess(scopeExit)) return operationCause ? Effect.failCause(operationCause) : Effect.void
      const closeCause = mapPlatformCloseCause(scopeExit.cause, failWith('close', temporary))
      if (closeCause) {
        if (!operationCause) return Effect.failCause(closeCause)
        if (checkpointFailed) return Effect.failCause(operationCause)
        return Effect.failCause(Cause.combine(operationCause, closeCause))
      }
      return operationCause
        ? Effect.failCause(Cause.combine(operationCause, scopeExit.cause))
        : Effect.failCause(scopeExit.cause)
    }),
  )
}

/**
 * Replaces `path` with `data` so readers see the old file or the new one, never a partial write. The data goes to a
 * temporary file in the same directory (`<name>.<random>.tmp`, so the rename stays on one volume), is synced, then
 * renamed over the target. The temporary file is removed on failure or interruption; a rename that fails because
 * the file is briefly locked is retried. Yields `false` only when `commitIf` declined the rename.
 */
export const writeFileAtomic = Effect.fnUntraced(function* <E = never, R = never>(
  path: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions<E, R> = {},
): Effect.fn.Return<boolean, AtomicWriteError | E, FileSystem.FileSystem | R> {
  const fs = yield* FileSystem.FileSystem
  const directory = dirname(path)
  if (options.makeDirectory)
    yield* fs.makeDirectory(directory, { recursive: true }).pipe(Effect.mapError(failWith('mkdir', directory)))
  const mode = options.mode ?? (yield* existingMode(fs, path))
  const checkpoint: Effect.Effect<void, E, R> = options.checkpoint ?? Effect.void
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const temporary = yield* Effect.sync(() =>
        join(directory, `${basename(path)}.${randomBytes(8).toString('hex')}.tmp`),
      )
      let owned = true
      yield* Effect.addFinalizer(() =>
        Effect.suspend(() =>
          owned ? Effect.uninterruptible(fs.remove(temporary, { force: true })).pipe(Effect.ignore) : Effect.void,
        ),
      )
      yield* stage(fs, temporary, bytes, mode, checkpoint)
      yield* checkpoint
      if (options.commitIf && !(yield* options.commitIf)) return false
      yield* Effect.uninterruptible(
        Effect.suspend(() => fs.rename(temporary, path)).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              owned = false
            }),
          ),
        ),
      ).pipe(
        Effect.retry({ while: isTransientRenameError, schedule: renameRetry, times: 3 }),
        Effect.mapError(failWith('rename', path)),
      )
      return true
    }),
  )
})
