import { createHash } from 'node:crypto'
import { isAbsolute, join, relative, resolve } from 'node:path'

import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

import { FileWriter } from '@/core/ports/file-writer.js'
import { CommandRunner } from '@/core/ports/process.js'
import { makeGitRunner } from '@/infrastructure/filesystem/git-runner.js'
import { discoverLocalPromptCatalog } from '@/infrastructure/workspace/prompt-local-catalog.js'
import { nativePromptPathSearch } from '@/infrastructure/workspace/prompt-native-search.js'
import { invalidatePromptPathInventory } from '@/infrastructure/workspace/prompt-path-search.js'
import {
  PROMPT_ATTACHMENT_MAX_BYTES,
  PROMPT_CONTEXT_SEARCH_MAX_RESULTS,
  type PromptAnnotation,
  type PromptAttachment,
  promptAttachmentSchema,
  type PromptContextSearchResult,
  type ResolvedPromptAttachment,
} from '@/shared/schemas/prompt-context.js'
import { insertRankedSearchResult, scorePromptCommandMatch, scorePromptSkillMatch } from '@/shared/search-ranking.js'

const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const metadataSchema = Schema.Struct({ ...promptAttachmentSchema.fields, content: Schema.String })
const decodeUnknownEffectMetadata = Schema.decodeUnknownEffect(metadataSchema)

/** The media type the bytes prove, or `undefined` when they contradict a declared image or PDF type. */
function identifyContent(bytes: Buffer, declared: string): { mediaType: string; content: string } | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return { mediaType: 'image/png', content: bytes.toString('base64') }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return { mediaType: 'image/jpeg', content: bytes.toString('base64') }
  if (/^GIF8[79]a/.test(bytes.subarray(0, 6).toString('ascii')))
    return { mediaType: 'image/gif', content: bytes.toString('base64') }
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP')
    return { mediaType: 'image/webp', content: bytes.toString('base64') }
  if (bytes.subarray(0, 5).toString() === '%PDF-')
    return { mediaType: 'application/pdf', content: bytes.toString('base64') }
  if (imageTypes.has(declared) || declared === 'application/pdf') return undefined
  try {
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (!bytes.some(byte => byte < 32 && byte !== 9 && byte !== 10 && byte !== 13))
      return { mediaType: 'text/plain', content }
  } catch {
    /* Non-text files stay available to the agent as immutable local files. */
  }
  return { mediaType: 'application/octet-stream', content: bytes.toString('base64') }
}

function annotationIdentity(annotation: PromptAnnotation | undefined): string {
  return JSON.stringify(
    annotation
      ? [
          annotation.pageUrl,
          annotation.pageTitle,
          annotation.comment,
          annotation.elementCount,
          annotation.regionCount,
          annotation.context,
        ]
      : null,
  )
}

function digest(value: Omit<ResolvedPromptAttachment, 'id'>): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        value.name,
        value.size,
        value.source,
        value.mediaType,
        value.content,
        ...(value.token === undefined ? [] : [value.token]),
        ...(value.annotation === undefined ? [] : [annotationIdentity(value.annotation)]),
      ]),
    )
    .digest('hex')
}

const promptAttachmentMessages = {
  'too-large': 'The file exceeds the 4 MiB attachment limit.',
  'not-a-file': 'Only files can be attached.',
  'format-mismatch': 'The file content does not match its format.',
  'outside-checkout': 'References must stay inside the selected checkout.',
  'file-changed': 'The file changed while it was being attached. Try again.',
  'command-unavailable': 'The command is no longer available in this checkout.',
  integrity: 'Attachment snapshot failed integrity validation.',
  io: 'The attachment could not be read or written.',
} as const

/** A prompt attachment could not be imported, attached, previewed or resolved. `io` carries the platform cause. */
export class PromptAttachmentError extends Schema.TaggedError<PromptAttachmentError>()('PromptAttachmentError', {
  code: Schema.Literals([
    'too-large',
    'not-a-file',
    'format-mismatch',
    'outside-checkout',
    'file-changed',
    'command-unavailable',
    'integrity',
    'io',
  ]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return promptAttachmentMessages[this.code]
  }
}

export type PromptAttachmentErrorCode = PromptAttachmentError['code']

const fail = (code: PromptAttachmentErrorCode) => Effect.fail(new PromptAttachmentError({ code }))
const ioError = (cause: unknown) => new PromptAttachmentError({ code: 'io', cause })
const orIo = Effect.mapError(ioError)

export interface PromptAttachmentImport {
  readonly name: string
  readonly mediaType: string
  readonly data: string
  readonly annotation?: PromptAnnotation
}

/** Content-addressed prompt attachment snapshots. Replaying a command never rereads a changed source file. */
export class PromptAttachments extends Context.Service<
  PromptAttachments,
  {
    /** Snapshots pasted or dropped bytes. */
    readonly import: (input: PromptAttachmentImport) => Effect.Effect<PromptAttachment, PromptAttachmentError>
    /** Loads verified snapshots and gives each a local copy the agent can read. */
    readonly resolve: (
      references: readonly PromptAttachment[],
    ) => Effect.Effect<readonly ResolvedPromptAttachment[], PromptAttachmentError>
    /** A data URL for an image, PDF or text snapshot; `null` for other content. */
    readonly preview: (reference: PromptAttachment) => Effect.Effect<string | null, PromptAttachmentError>
    /** Checkout files, or the checkout's local skills and commands. */
    readonly search: (
      root: string,
      kind: 'file' | 'command',
      query: string,
    ) => Effect.Effect<PromptContextSearchResult, PromptAttachmentError>
    /** Snapshots a checkout file, folder listing, skill or command. */
    readonly attach: (
      root: string,
      path: string,
      kind: 'file' | 'skill' | 'command',
    ) => Effect.Effect<PromptAttachment, PromptAttachmentError>
  }
>()('watchtower/workspace/PromptAttachments') {}

function escapesCheckout(path: string, local: string): boolean {
  return (
    isAbsolute(path) ||
    local === '..' ||
    local.startsWith('../') ||
    local.startsWith('..\\') ||
    isAbsolute(local) ||
    local.split(/[\\/]/).includes('.git')
  )
}

/** Keeps snapshots as `<id>.json` in `directory` and the agent-readable copies in `<directory>/<id>/`. */
export const PromptAttachmentsLive = (
  directory: string,
): Layer.Layer<PromptAttachments, never, FileSystem.FileSystem | FileWriter | CommandRunner> =>
  Layer.effect(
    PromptAttachments,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const writer = yield* FileWriter
      const git = makeGitRunner(yield* CommandRunner)
      const catalog = (root: string) =>
        Effect.tryPromise({ try: () => discoverLocalPromptCatalog(root), catch: ioError })

      const save = Effect.fnUntraced(function* (
        bytes: Buffer,
        name: string,
        declared: string,
        source: PromptAttachment['source'],
        token?: string,
        annotation?: PromptAnnotation,
      ) {
        if (bytes.length > PROMPT_ATTACHMENT_MAX_BYTES) return yield* fail('too-large')
        const identified = identifyContent(bytes, declared)
        if (!identified) return yield* fail('format-mismatch')
        const value = {
          name,
          size: bytes.length,
          source,
          ...(token ? { token } : {}),
          ...(annotation ? { annotation } : {}),
          ...identified,
        }
        const id = digest(value)
        const file = join(directory, `${id}.json`)
        // A snapshot is content-addressed, so an existing one already holds these bytes.
        if (!(yield* fs.exists(file).pipe(orIo)))
          yield* writer
            .writeAtomic(file, JSON.stringify({ id, ...value }), { mode: 0o600, makeDirectory: true })
            .pipe(orIo)
        const attachment: PromptAttachment = {
          id,
          name,
          size: value.size,
          source,
          ...(value.token ? { token: value.token } : {}),
          ...(value.annotation ? { annotation: value.annotation } : {}),
          mediaType: value.mediaType,
        }
        return attachment
      })

      const load = Effect.fnUntraced(function* (reference: PromptAttachment) {
        const text = yield* fs.readFileString(join(directory, `${reference.id}.json`)).pipe(orIo)
        const parsed = yield* Effect.try({
          try: () => JSON.parse(text) as unknown,
          catch: cause => new PromptAttachmentError({ code: 'integrity', cause }),
        }).pipe(
          Effect.flatMap(decodeUnknownEffectMetadata),
          Effect.mapError(cause =>
            cause instanceof PromptAttachmentError ? cause : new PromptAttachmentError({ code: 'integrity', cause }),
          ),
        )
        const { id, ...value } = parsed
        if (
          digest(value) !== id ||
          annotationIdentity(value.annotation) !== annotationIdentity(reference.annotation) ||
          ['name', 'mediaType', 'source', 'size', 'token'].some(
            key => Reflect.get(value, key) !== Reflect.get(reference, key),
          )
        )
          return yield* fail('integrity')
        const localPath = join(
          directory,
          id,
          (reference.name.split(/[\\/]/).pop() ?? 'attachment').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 150) ||
            'attachment',
        )
        const bytes = Buffer.from(value.content, value.mediaType === 'text/plain' ? 'utf8' : 'base64')
        // The copy is derived from the verified snapshot: it is written only when it is missing or no longer matches (an
        // agent edited it, or an earlier write was cut short), so an intact copy is never rewritten under a reader.
        const existing = yield* Effect.option(fs.readFile(localPath))
        if (Option.isNone(existing) || !bytes.equals(existing.value))
          yield* writer.writeAtomic(localPath, bytes, { mode: 0o600, makeDirectory: true }).pipe(orIo)
        const resolved: ResolvedPromptAttachment = { ...parsed, localPath }
        return resolved
      })

      const checkoutFile = Effect.fnUntraced(function* (root: string, path: string) {
        const canonicalRoot = yield* fs.realPath(root).pipe(orIo)
        const candidate = yield* fs.realPath(resolve(canonicalRoot, path)).pipe(orIo)
        const local = relative(canonicalRoot, candidate)
        if (!local || escapesCheckout(path, local)) return yield* fail('outside-checkout')
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* fs.open(candidate, { flag: 'r' }).pipe(orIo)
            const info = yield* handle.stat.pipe(orIo)
            if (info.type !== 'File') return yield* fail('not-a-file')
            const size = Number(info.size)
            if (size > PROMPT_ATTACHMENT_MAX_BYTES) return yield* fail('too-large')
            // One byte past the recorded size shows a file that grew while it was read.
            const bytes = Buffer.alloc(Math.min(size + 1, PROMPT_ATTACHMENT_MAX_BYTES + 1))
            let length = 0
            while (length < bytes.length) {
              const read = yield* handle.read(bytes.subarray(length)).pipe(orIo)
              if (!read) break
              length += read
            }
            const after = yield* handle.stat.pipe(orIo)
            const mtime = (stat: FileSystem.File.Info) => Option.getOrUndefined(stat.mtime)?.getTime()
            if (length !== size || Number(after.size) !== size || mtime(after) !== mtime(info))
              return yield* fail('file-changed')
            return bytes.subarray(0, length)
          }),
        )
      })

      const folderListing = Effect.fnUntraced(function* (root: string, path: string) {
        const canonicalRoot = yield* fs.realPath(root).pipe(orIo)
        const target = yield* fs.realPath(resolve(root, path)).pipe(orIo)
        if (escapesCheckout(path, relative(canonicalRoot, target))) return yield* fail('outside-checkout')
        if ((yield* fs.stat(target).pipe(orIo)).type !== 'Directory') return yield* fail('outside-checkout')
        // The bounded runner caps the listing at 1 MiB, so a huge checkout fails instead of buffering it all.
        const result = yield* git
          .runGit(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', path])
          .pipe(orIo)
        if (result.exitCode !== 0) return yield* Effect.fail(ioError(`git ls-files exited with ${result.exitCode}`))
        const paths = result.stdout.split('\0').filter(Boolean)
        invalidatePromptPathInventory(root)
        return `Directory reference ${JSON.stringify(path)} in the selected checkout. Inspect files using your tools.\n${paths.slice(0, 200).join('\n')}${paths.length > 200 ? '\nListing limited to 200 files.' : ''}`
      })

      return PromptAttachments.of({
        import: Effect.fn('PromptAttachments.import')(function* (input: PromptAttachmentImport) {
          return yield* save(
            Buffer.from(input.data, 'base64'),
            input.name,
            input.mediaType,
            'file',
            undefined,
            input.annotation,
          )
        }),
        resolve: Effect.fn('PromptAttachments.resolve')(function* (references: readonly PromptAttachment[]) {
          return yield* Effect.forEach(references, load, { concurrency: 'unbounded' })
        }),
        preview: Effect.fn('PromptAttachments.preview')(function* (reference: PromptAttachment) {
          const value = yield* load(reference)
          if (imageTypes.has(value.mediaType) || value.mediaType === 'application/pdf')
            return `data:${value.mediaType};base64,${value.content}`
          if (value.mediaType === 'text/plain') {
            const limit = 256 * 1024
            const text =
              value.content.slice(0, limit) +
              (value.content.length > limit ? '\n[Preview limited to 256 KiB of text.]' : '')
            return `data:text/plain;charset=utf-8;base64,${Buffer.from(text, 'utf8').toString('base64')}`
          }
          return null
        }),
        search: Effect.fn('PromptAttachments.search')(function* (
          root: string,
          kind: 'file' | 'command',
          query: string,
        ) {
          if (kind === 'file')
            return yield* Effect.tryPromise({ try: () => nativePromptPathSearch.search(root, query), catch: ioError })
          const needle = query.trim().toLocaleLowerCase()
          const ranked: Array<{
            item: { path: string; label: string; description?: string; kind: 'skill' | 'command' }
            score: number
            tieBreaker: string
          }> = []
          let matchCount = 0
          for (const item of yield* catalog(root)) {
            const score =
              item.kind === 'skill'
                ? scorePromptSkillMatch(item.label, item.description, needle)
                : scorePromptCommandMatch(item.label, item.description, needle)
            if (score === null) continue
            matchCount += 1
            insertRankedSearchResult(ranked, { item, score, tieBreaker: item.path }, PROMPT_CONTEXT_SEARCH_MAX_RESULTS)
          }
          const result: PromptContextSearchResult = {
            items: ranked.map(({ item }) => ({
              ...item,
              ...(item.description ? { description: item.description.slice(0, 512) } : {}),
            })),
            truncated: matchCount > PROMPT_CONTEXT_SEARCH_MAX_RESULTS,
          }
          return result
        }),
        attach: Effect.fn('PromptAttachments.attach')(function* (
          root: string,
          path: string,
          kind: 'file' | 'skill' | 'command',
        ) {
          const localEntry =
            kind === 'file' ? undefined : (yield* catalog(root)).find(item => item.path === path && item.kind === kind)
          if (kind !== 'file' && !localEntry) return yield* fail('command-unavailable')
          if (kind === 'file' && path.endsWith('/'))
            return yield* save(Buffer.from(yield* folderListing(root, path), 'utf8'), path, 'text/plain', 'reference')
          return yield* save(
            yield* checkoutFile(root, path),
            path,
            '',
            kind === 'file' ? 'reference' : kind,
            localEntry ? `${kind === 'skill' ? '$' : '/'}${localEntry.label}` : undefined,
          )
        }),
      })
    }),
  )
