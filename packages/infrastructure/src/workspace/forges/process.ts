import { join } from 'node:path'

import { CommandRunner } from '@watchtower/core/ports/process'
import { WorkspacePullRequestError } from '@watchtower/core/ports/workspace-pull-requests'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'

const isWorkspacePullRequestError = Schema.is(WorkspacePullRequestError)

export const FORGE_OUTPUT_MAX_BYTES = 4 * 1024 * 1024
const STDERR_MAX_BYTES = 16 * 1024

export const forgeFailure = (code: WorkspacePullRequestError['code']) =>
  new WorkspacePullRequestError({ code, message: `Pull request operation ${code}` })

/** Variables that would point a CLI at another repository or prompt for input are cleared for every forge CLI. */
const scrubbedEnvironment: Readonly<Record<string, string | undefined>> = {
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_OBJECT_DIRECTORY: undefined,
  GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
  GIT_TERMINAL_PROMPT: '0',
}

export interface ForgeCommandOptions {
  readonly env?: Readonly<Record<string, string | undefined>>
  /** Exit codes that count as success. Defaults to 0. */
  readonly accepted?: readonly number[]
  /** Maps a rejected exit to a failure code from what the CLI printed on stderr. Defaults to `failed`. */
  readonly classify?: (stderr: string, exitCode: number) => WorkspacePullRequestError['code']
  readonly timeout?: Duration.Duration
}

/** Runs a forge CLI in the checkout with bounded output. stdout is returned; stderr is used only to classify. */
export const runForgeCommand = Effect.fn('ForgeCommand.run')(function* (
  root: string,
  command: string,
  args: readonly string[],
  options: ForgeCommandOptions = {},
) {
  const runner = yield* CommandRunner
  const execution = Effect.scoped(
    Effect.gen(function* () {
      const process = yield* runner
        .start(command, args, {
          cwd: root,
          extendEnv: true,
          env: { ...scrubbedEnvironment, ...options.env },
          windowsHide: true,
          // stderr is read only to classify a failure, as signed out or not found.
          pipeStderr: true,
        })
        .pipe(Effect.mapError(() => forgeFailure('unavailable')))
      const chunks: Uint8Array[] = []
      let size = 0
      const errors: Uint8Array[] = []
      let errorSize = 0
      yield* Effect.all(
        [
          Stream.runForEach(process.stdout, chunk => {
            size += chunk.byteLength
            if (size > FORGE_OUTPUT_MAX_BYTES) return Effect.fail(forgeFailure('output-limit'))
            chunks.push(chunk)
            return Effect.void
          }),
          Stream.runForEach(process.stderr, chunk =>
            Effect.sync(() => {
              if (errorSize >= STDERR_MAX_BYTES) return
              errorSize += chunk.byteLength
              errors.push(chunk)
            }),
          ),
        ],
        { concurrency: 2, discard: true },
      ).pipe(Effect.mapError(error => (isWorkspacePullRequestError(error) ? error : forgeFailure('failed'))))
      const exitCode = yield* process.exitCode.pipe(Effect.mapError(() => forgeFailure('failed')))
      if (!(options.accepted ?? [0]).includes(exitCode)) {
        const stderr = Buffer.concat(errors).toString('utf8')
        return yield* forgeFailure(options.classify?.(stderr, exitCode) ?? 'failed')
      }
      return Buffer.concat(chunks).toString('utf8')
    }),
  )
  const result = yield* execution.pipe(Effect.timeoutOption(options.timeout ?? Duration.seconds(30)))
  return Option.isSome(result) ? result.value : yield* forgeFailure('timeout')
})

/** Writes `body` to a private temporary file for a CLI's `--body-file` style flag; removed when `use` ends. */
export const withBodyFile = <A, E, R>(body: string, use: (file: string) => Effect.Effect<A, E, R>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const directory = yield* fs
        .makeTempDirectoryScoped({ prefix: 'watchtower-pr-' })
        .pipe(Effect.mapError(() => forgeFailure('failed')))
      const file = join(directory, 'body.txt')
      yield* fs.writeFileString(file, body, { mode: 0o600 }).pipe(Effect.mapError(() => forgeFailure('failed')))
      return yield* use(file)
    }),
  )

export function decodeForgeJson<S extends Schema.Top>(schema: S, raw: string) {
  return Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(raw).pipe(
    Effect.mapError(() => forgeFailure('failed')),
  )
}

/** Clips a patch to the display limit and reports whether anything was cut. */
export function boundedPatch(patch: string, maxBytes: number): { readonly patch: string; readonly truncated: boolean } {
  const bytes = Buffer.byteLength(patch)
  if (bytes <= maxBytes) return { patch, truncated: false }
  return { patch: Buffer.from(patch).subarray(0, maxBytes).toString('utf8'), truncated: true }
}

export const clip = (value: string, max = 65_536) => value.slice(0, max)
