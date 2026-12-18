import { basename, dirname, extname, join, resolve } from 'node:path'

import { type ExternalEditorError, ExternalEditors } from '@watchtower/core/ports/external-editors'
import {
  entryMetadata,
  regularFileSize,
  resolveContainedPath,
} from '@watchtower/infrastructure/workspace/checkout-inspector-paths'
import {
  CheckoutNavigationError,
  checkoutNavigationMessages,
  CheckoutNavigationRpcGroup,
} from '@watchtower/shared/rpc/checkout-navigation'
import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import type { EditorPosition, ExternalEditorId } from '@watchtower/shared/schemas/external-editors'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'

import { rpcBoundary } from '@/platform/electron/main/rpc/rpc-boundary.js'

export interface CheckoutNavigationNative {
  readonly openPath: (absolute: string) => Promise<string>
  readonly openExternal: (uri: string) => Promise<void>
  readonly reveal: (absolute: string) => void | Promise<void>
  readonly chooseSavePath?: ((name: string) => Promise<string | null>) | undefined
}

const native: CheckoutNavigationNative = {
  chooseSavePath: async name => {
    const { app, dialog } = await import('electron')
    const result = await dialog.showSaveDialog({
      title: 'Save file copy',
      defaultPath: join(app.getPath('downloads'), name),
    })
    return result.canceled ? null : (result.filePath ?? null)
  },
  openPath: async absolute => (await import('electron')).shell.openPath(absolute),
  openExternal: async uri => (await import('electron')).shell.openExternal(uri),
  reveal: async absolute => {
    ;(await import('electron')).shell.showItemInFolder(absolute)
  },
}
const DOCUMENT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.csv',
  '.tsv',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.xml',
  '.log',
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.svg',
  '.avif',
  '.ico',
  '.docx',
  '.xlsx',
  '.pptx',
  '.odt',
  '.ods',
  '.odp',
  '.rtf',
  '.epub',
  '.mp3',
  '.wav',
  '.ogg',
  '.m4a',
  '.flac',
  '.mp4',
  '.webm',
  '.mov',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.sqlite',
  '.sqlite3',
])

function failure(code: CheckoutNavigationError['code']): CheckoutNavigationError {
  return new CheckoutNavigationError({ code, message: checkoutNavigationMessages[code] })
}

/** Every handler already fails with the wire error; only defects are logged, and they cross as `failed`. */
const guard = rpcBoundary({
  op: 'rpc.checkout-navigation',
  expected: (error: CheckoutNavigationError) => error,
  unexpected: () => failure('failed'),
}).effect

/** Editors that register a `<scheme>://file/<path>` handler, the fallback when detection did not find their executable. */
const EDITOR_URL_SCHEMES: Partial<Record<ExternalEditorId, string>> = {
  vscode: 'vscode',
  'vscode-insiders': 'vscode-insiders',
  cursor: 'cursor',
  windsurf: 'windsurf',
  vscodium: 'vscodium',
}

export function checkoutEditorUri(scheme: string, absolute: string, position: EditorPosition = {}): string {
  const normalized = absolute.replaceAll('\\', '/')
  const encoded = normalized
    .split('/')
    .map((segment, index) => (index === 0 && /^[A-Za-z]:$/.test(segment) ? segment : encodeURIComponent(segment)))
    .join('/')
  const suffix = position.line === undefined ? '' : `:${position.line}:${position.column ?? 1}`
  return `${scheme}://file${encoded.startsWith('/') ? encoded : `/${encoded}`}${suffix}`
}

const editorFailure = (error: ExternalEditorError): CheckoutNavigationError =>
  failure(
    error.code === 'not-installed'
      ? 'editor-not-installed'
      : error.code === 'unsupported-path'
        ? 'unsupported-path'
        : 'failed',
  )

export function checkoutNavigationHandlers<R = never>(options: {
  readonly resolveCheckoutPath: (scope: CheckoutScope) => Effect.Effect<string, unknown, R>
  readonly native?: CheckoutNavigationNative | undefined
}) {
  const adapter = options.native ?? native
  const file = Effect.fn('CheckoutNavigation.target')(function* (
    request: CheckoutScope & { readonly path: string },
    fileOnly = false,
  ) {
    const root = yield* options.resolveCheckoutPath(request).pipe(Effect.mapError(() => failure('unavailable')))
    const target = yield* resolveContainedPath(root, request.path).pipe(
      Effect.mapError(error => failure(error.code === 'outside-checkout' ? 'outside-checkout' : 'not-found')),
    )
    const info = yield* regularFileSize(target.absolute).pipe(Effect.mapError(() => failure('not-found')))
    if (!info.isFile() && (fileOnly || !info.isDirectory())) return yield* failure('not-found')
    return { absolute: target.absolute, directory: info.isDirectory() }
  })
  return CheckoutNavigationRpcGroup.toLayer({
    'checkout:downloadFile': request =>
      guard(
        Effect.scoped(
          Effect.gen(function* () {
            const { absolute: source } = yield* file(request, true)
            const chooseSavePath = adapter.chooseSavePath
            if (!chooseSavePath) return yield* failure('unavailable')
            const selected = yield* Effect.tryPromise({
              try: () => chooseSavePath(basename(source)),
              catch: () => failure('save-failed'),
            })
            if (!selected) return false
            const destination = resolve(selected)
            if (destination === source) return true
            const fs = yield* FileSystem.FileSystem
            const copy = Effect.gen(function* () {
              if (yield* fs.exists(destination)) {
                const info = yield* entryMetadata(destination)
                if (info.isSymbolicLink() || !info.isFile()) return yield* failure('save-failed')
              }
              const staging = yield* fs.makeTempDirectoryScoped({
                directory: dirname(destination),
                prefix: '.watchtower-download-',
              })
              const temporary = join(staging, basename(destination))
              yield* fs.copyFile(source, temporary)
              yield* fs.rename(temporary, destination)
              return true
            })
            return yield* copy.pipe(Effect.mapError(() => failure('save-failed')))
          }),
        ),
      ),
    'checkout:openFile': request =>
      guard(
        Effect.gen(function* () {
          const { absolute, directory } = yield* file(request)
          const editors = yield* ExternalEditors
          const position = { line: request.line, column: request.column }
          const editor = request.editor ?? (yield* editors.list())[0]?.id
          if (editor === undefined) return yield* failure('choose-editor')
          if (editor === 'system') {
            if (!directory && !DOCUMENT_EXTENSIONS.has(extname(absolute).toLowerCase()))
              return yield* failure('choose-editor')
            const result = yield* Effect.tryPromise({
              try: () => adapter.openPath(absolute),
              catch: () => failure('failed'),
            })
            if (result) return yield* failure('failed')
            return
          }
          const opened = editors.open(editor, { path: absolute, ...position }).pipe(Effect.mapError(editorFailure))
          const scheme = EDITOR_URL_SCHEMES[editor]
          if (scheme === undefined) return yield* opened
          // An editor that registers a URL handler still opens when its executable sits outside the known places.
          yield* opened.pipe(
            Effect.catchIf(
              error => error.code === 'editor-not-installed',
              () =>
                Effect.tryPromise({
                  try: () => adapter.openExternal(checkoutEditorUri(scheme, absolute, position)),
                  catch: () => failure('failed'),
                }),
            ),
          )
        }),
      ),
    'checkout:revealFile': request =>
      guard(
        Effect.gen(function* () {
          const { absolute } = yield* file(request)
          yield* Effect.tryPromise({
            try: async () => {
              await adapter.reveal(absolute)
            },
            catch: () => failure('failed'),
          })
        }),
      ),
  })
}
