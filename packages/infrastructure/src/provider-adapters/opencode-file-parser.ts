import type { ScanPricing } from '@watchtower/core/domain/pricing/scan-pricing'
import { catchUnlessScanAborted } from '@watchtower/core/ingestion/reconciliation/scan-control'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { readFile } from 'fs/promises'
import { join } from 'path'

import { readDirectoryOrEmpty, scanIo } from '../ingestion/scan-io.js'
import { captureScanPricing } from '../pricing/models.js'
import {
  buildAssistantCallResult,
  decodeMessageRole,
  decodeMessageValue,
  decodePartJson,
  type MessageData,
  type PartData,
  sanitize,
} from './session-message.js'
import type { ParsedProviderCall, ProviderScanContext, SessionParser, SessionSource } from './types.js'

// OpenCode 1.1+ file layout:
// storage/session/<projectID>/<sessionID>.json
// storage/message/<sessionID>/<messageID>.json
// storage/part/<messageID>/<partID>.json

const createdAtSchema = Schema.optional(Schema.Union([Schema.Number, Schema.String]))
const fileTimeSchema = Schema.Struct({ created: createdAtSchema })

const sessionMetaSchema = Schema.Struct({
  id: Schema.optional(Schema.NullOr(Schema.String)),
  directory: Schema.optional(Schema.NullOr(Schema.String)),
  title: Schema.optional(Schema.NullOr(Schema.String)),
  time: Schema.optional(fileTimeSchema),
})

// Nested vendor fields stay unknown, so a malformed one that is never read cannot reject the message.
const fileMessageSchema = Schema.Struct({
  id: Schema.optional(Schema.NullOr(Schema.String)),
  role: Schema.optional(Schema.Unknown),
  time: Schema.optional(fileTimeSchema),
  modelID: Schema.optional(Schema.Unknown),
  model: Schema.optional(Schema.Unknown),
  cost: Schema.optional(Schema.Unknown),
  tokens: Schema.optional(Schema.Unknown),
  usage: Schema.optional(Schema.Unknown),
})

const decodeSessionMetaJson = Schema.decodeUnknownResult(Schema.fromJsonString(sessionMetaSchema))
const decodeFileMessageJson = Schema.decodeUnknownResult(Schema.fromJsonString(fileMessageSchema))
type SessionMeta = Schema.Schema.Type<typeof sessionMetaSchema>
type FileMessageData = Schema.Schema.Type<typeof fileMessageSchema> & { readonly id: string }

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause), { cause })
}

const readJsonText = Effect.fnUntraced(function* (path: string): Effect.fn.Return<string | null, Error> {
  return yield* scanIo(() => readFile(path, 'utf8')).pipe(catchUnlessScanAborted(() => Effect.succeed(null)))
})

function metaDirectory(meta: SessionMeta): string | undefined {
  return meta.directory || undefined
}

function metaProject(meta: SessionMeta): string {
  return sanitize(metaDirectory(meta) || meta.title || '')
}

function createdAt(value: FileMessageData['time'] | SessionMeta['time']): number | string | undefined {
  return value?.created
}

function compareMessages(a: FileMessageData, b: FileMessageData): number {
  const byTime = ((createdAt(a.time) ?? 0) as number) - ((createdAt(b.time) ?? 0) as number)
  if (byTime !== 0) return byTime
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

const readParts = Effect.fnUntraced(function* (
  dataDir: string,
  messageId: string,
): Effect.fn.Return<PartData[], Error> {
  const dir = join(dataDir, 'storage', 'part', messageId)
  const files = (yield* readDirectoryOrEmpty(dir)).sort()
  const parts: PartData[] = []
  for (const file of files) {
    if (!file.endsWith('.json')) continue
    const raw = yield* readJsonText(join(dir, file))
    if (raw === null) continue
    const decoded = decodePartJson(raw)
    if (Result.isSuccess(decoded)) parts.push(decoded.success)
  }
  return parts
})

export const discoverOpenCodeFileSessionsEffect = Effect.fn('discoverOpenCodeFileSessions')(function* (
  dataDir: string,
  providerName: string,
): Effect.fn.Return<SessionSource[], Error> {
  const sessionRoot = join(dataDir, 'storage', 'session')
  const projectDirs = yield* readDirectoryOrEmpty(sessionRoot)
  const sources: SessionSource[] = []

  for (const project of projectDirs) {
    const sessionFiles = yield* readDirectoryOrEmpty(join(sessionRoot, project))
    for (const file of sessionFiles) {
      if (!file.endsWith('.json')) continue
      const path = join(sessionRoot, project, file)
      const raw = yield* readJsonText(path)
      if (raw === null) continue
      const decoded = decodeSessionMetaJson(raw)
      if (Result.isFailure(decoded)) continue
      const meta = decoded.success
      const id = meta.id ?? ''
      if (!id) continue
      const directory = metaDirectory(meta)
      sources.push({
        path,
        project: metaProject(meta),
        provider: providerName,
        ...(directory ? { workingDirectory: directory } : {}),
      })
    }
  }
  return sources
})

function parseOpenCodeFileStream(
  source: SessionSource,
  seenKeys: Set<string>,
  dataDir: string,
  providerName: string,
  pricing: ScanPricing,
  onUnparsedCall?: Effect.Effect<void>,
): Stream.Stream<ParsedProviderCall, Error> {
  const parseEffect = Effect.fn('parseOpenCodeFileSession')(function* (): Effect.fn.Return<
    Stream.Stream<ParsedProviderCall, Error>,
    Error
  > {
    const rawMeta = yield* readJsonText(source.path)
    if (rawMeta === null) return Stream.empty
    const decodedMeta = decodeSessionMetaJson(rawMeta)
    if (Result.isFailure(decodedMeta)) return Stream.empty
    const meta = decodedMeta.success
    const sessionId = meta.id ?? ''
    if (!sessionId) return Stream.empty
    const directory = metaDirectory(meta)

    const messageDir = join(dataDir, 'storage', 'message', sessionId)
    const messageFiles = yield* readDirectoryOrEmpty(messageDir)
    const messages: FileMessageData[] = []
    for (const file of messageFiles) {
      if (!file.endsWith('.json')) continue
      const raw = yield* readJsonText(join(messageDir, file))
      if (raw === null) continue
      const decoded = decodeFileMessageJson(raw)
      if (Result.isFailure(decoded)) {
        if (onUnparsedCall) yield* onUnparsedCall
        continue
      }
      messages.push({ ...decoded.success, id: decoded.success.id ?? file.replace(/\.json$/, '') })
    }
    messages.sort(compareMessages)

    let currentUserMessage = ''
    return Stream.fromIterable(messages).pipe(
      Stream.rechunk(1),
      Stream.mapEffect(message =>
        Effect.gen(function* () {
          const decodedRole = decodeMessageRole(message)
          if (Result.isFailure(decodedRole)) {
            if (onUnparsedCall) yield* onUnparsedCall
            return Result.fail(undefined)
          }
          const role = decodedRole.success
          if (role === 'user') {
            const parts = yield* readParts(dataDir, message.id)
            const text = parts
              .filter(part => part.type === 'text')
              .map(part => part.text ?? '')
              .filter(Boolean)
              .join(' ')
            if (text) currentUserMessage = text
            return Result.fail(undefined)
          }

          if (role !== 'assistant' && role !== 'model') return Result.fail(undefined)
          const dedupKey = `${providerName}:${sessionId}:${message.id}`
          if (seenKeys.has(dedupKey)) return Result.fail(undefined)

          const decodedData = decodeMessageValue(message, role)
          if (Result.isFailure(decodedData)) {
            // A malformed call still reads its parts and claims its key.
            yield* readParts(dataDir, message.id)
            seenKeys.add(dedupKey)
            if (onUnparsedCall) yield* onUnparsedCall
            return Result.fail(undefined)
          }
          const parts = yield* readParts(dataDir, message.id)
          const data: MessageData = decodedData.success
          const callResult = yield* Effect.try({
            try: () =>
              buildAssistantCallResult({
                providerName,
                dedupKey,
                sessionId,
                data,
                parts,
                timeCreatedMs: (createdAt(message.time) ?? createdAt(meta.time) ?? 0) as number,
                userMessage: currentUserMessage,
                ...(directory ? { directory } : {}),
                pricing,
              }),
            catch: toError,
          })
          if (Result.isFailure(callResult)) {
            seenKeys.add(dedupKey)
            if (onUnparsedCall) yield* onUnparsedCall
            return Result.fail(undefined)
          }
          const call = callResult.success
          if (!call) return Result.fail(undefined)

          // Only a call that was built and priced claims its key.
          seenKeys.add(dedupKey)
          return Result.succeed(call)
        }),
      ),
      Stream.filterMap(call => call),
    )
  })

  return Stream.unwrap(parseEffect())
}

export function createOpenCodeFileSessionParser(
  source: SessionSource,
  seenKeys: Set<string>,
  dataDir: string,
  providerName: string,
  pricing?: ScanPricing,
  context?: ProviderScanContext,
): SessionParser {
  const activePricing = context?.pricing ?? pricing ?? captureScanPricing()
  const parseStream: NonNullable<SessionParser['parseStream']> = onUnparsedCall =>
    parseOpenCodeFileStream(source, seenKeys, dataDir, providerName, activePricing, onUnparsedCall)

  return {
    parseStream,
  }
}
