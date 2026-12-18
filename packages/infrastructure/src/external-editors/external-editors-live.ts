import {
  ExternalEditorError,
  ExternalEditors,
  type ExternalEditorTarget,
} from '@watchtower/core/ports/external-editors'
import type { ExternalEditorId } from '@watchtower/shared/schemas/external-editors'
import * as Config from 'effect/Config'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as ChildProcess from 'effect/process/ChildProcess'
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'

import { EDITOR_CATALOG, type EditorDefinition } from './catalog.js'
import { type DetectedEditor, detectEditors, type EditorHost } from './detection.js'
import { editorLaunchArgs, isLaunchablePath } from './launch-args.js'

/** Starts `command` with `args` as a detached process that outlives the call; fails when it cannot start. */
export type EditorLauncher = (command: string, args: ReadonlyArray<string>) => Effect.Effect<void, unknown>

export interface ExternalEditorsOptions {
  /** The machine detection reads: environment values and read-only file lookups. */
  readonly host: EditorHost
  /** Starts the editor process. Tests pass a recorder, so no editor is ever launched by a test. */
  readonly launch: EditorLauncher
  readonly catalog?: readonly EditorDefinition[] | undefined
}

/** The service over an explicit host and launcher; the detected list is kept until a caller asks for a refresh. */
export const makeExternalEditors = Effect.fn('ExternalEditors.make')(function* (options: ExternalEditorsOptions) {
  const [cached, invalidate] = yield* Effect.cachedInvalidateWithTTL(
    detectEditors(options.host, options.catalog ?? EDITOR_CATALOG),
    Duration.infinity,
  )
  const detected = (refresh: boolean): Effect.Effect<ReadonlyArray<DetectedEditor>> =>
    refresh ? Effect.andThen(invalidate, cached) : cached
  const find = (editors: ReadonlyArray<DetectedEditor>, id: ExternalEditorId) =>
    Option.fromUndefinedOr(editors.find(editor => editor.id === id))

  return ExternalEditors.of({
    list: Effect.fn('ExternalEditors.list')(function* (request) {
      const editors = yield* detected(request?.refresh === true)
      return editors.map(({ id, label, icon }) => ({ id, label, icon }))
    }),
    open: Effect.fn('ExternalEditors.open')(function* (editor: ExternalEditorId, target: ExternalEditorTarget) {
      if (!isLaunchablePath(target.path, options.host.platform))
        return yield* new ExternalEditorError({ code: 'unsupported-path', editor })
      // A stale list may miss an editor installed since; detect once more before giving up.
      const cachedMatch = find(yield* detected(false), editor)
      const resolved = Option.isSome(cachedMatch) ? cachedMatch : find(yield* detected(true), editor)
      if (Option.isNone(resolved)) return yield* new ExternalEditorError({ code: 'not-installed', editor })
      const { command, style } = resolved.value
      yield* options
        .launch(command, editorLaunchArgs(style, target.path, target))
        .pipe(Effect.mapError(cause => new ExternalEditorError({ code: 'launch-failed', editor, cause })))
    }),
  })
})

const optionalVariable = (name: string) => Config.String(name).pipe(Config.option)

/** The variables detection reads; Windows names are matched without regard to case by the host. */
const editorEnvironment = Config.all({
  PATH: optionalVariable('PATH'),
  HOME: optionalVariable('HOME'),
  XDG_DATA_HOME: optionalVariable('XDG_DATA_HOME'),
  LOCALAPPDATA: optionalVariable('LOCALAPPDATA'),
  ProgramFiles: optionalVariable('ProgramFiles'),
  ProgramW6432: optionalVariable('ProgramW6432'),
  'ProgramFiles(x86)': optionalVariable('ProgramFiles(x86)'),
}).pipe(
  Config.map(values =>
    Object.fromEntries(
      Object.entries(values).flatMap(([name, value]) => (Option.isSome(value) ? [[name, value.value]] : [])),
    ),
  ),
)

/** Variables an Electron parent sets that would turn the editor's own Electron executable into plain Node. */
const SCRUBBED_ENVIRONMENT = { ELECTRON_RUN_AS_NODE: undefined, ELECTRON_NO_ATTACH_CONSOLE: undefined }

/**
 * Detection over the real file system and environment, launches through the main isolate's `ChildProcessSpawner`:
 * no shell, argv as an array, detached and unreferenced so the editor outlives the request and Watchtower.
 */
export const ExternalEditorsLive: Layer.Layer<
  ExternalEditors,
  never,
  FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
> = Layer.effect(
  ExternalEditors,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const env = yield* editorEnvironment.pipe(Effect.orElseSucceed(() => ({})))
    const host: EditorHost = {
      platform: process.platform,
      env,
      isFile: path =>
        fs.stat(path).pipe(
          Effect.map(info => info.type === 'File'),
          Effect.orElseSucceed(() => false),
        ),
      listDirectory: path => fs.readDirectory(path).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])),
    }
    const launch: EditorLauncher = (command, args) =>
      spawner
        .spawn(
          ChildProcess.make(command, args, {
            shell: false,
            detached: true,
            // A hidden start would hide a GUI editor's first window on Windows.
            windowsHide: false,
            stdin: 'ignore',
            stdout: 'ignore',
            stderr: 'ignore',
            extendEnv: true,
            env: SCRUBBED_ENVIRONMENT,
          }),
        )
        .pipe(
          Effect.flatMap(handle => handle.unref),
          Effect.asVoid,
          Effect.scoped,
        )
    return yield* makeExternalEditors({ host, launch })
  }),
)
