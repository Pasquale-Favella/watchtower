import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import * as Schema from 'effect/Schema'

import { persistedStorageAtom, readPersisted, writePersisted } from '@/renderer/platform/atoms/persisted.js'
import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc.js'
import { type PromptAttachment, promptAttachmentsSchema } from '@/shared/schemas/prompt-context.js'
import { type ConversationId, conversationIdSchema, type TaskId } from '@/shared/schemas/workspace.js'

import type { WorkspaceRequest } from '../lib.js'
import { workspaceProjectionAtom } from '../workspace-atoms.js'

const decodeUnknownOptionStructConversationIdConversationId = Schema.decodeUnknownOption(
  Schema.Struct({ conversationId: conversationIdSchema }),
)

const runtime = ApplicationClient.runtime.factory(get =>
  Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer),
)
export const importAtom = runtime.fn<WorkspaceRequest<'workspace:importAttachment'>>()(request =>
  Effect.gen(function* () {
    const client = yield* ApplicationClient
    return yield* client('workspace:importAttachment', request)
  }),
)
export const attachAtom = runtime.fn<WorkspaceRequest<'workspace:attachPromptContext'>>()(request =>
  Effect.gen(function* () {
    const client = yield* ApplicationClient
    return yield* client('workspace:attachPromptContext', request)
  }),
)
export const resolveReferenceAtom = runtime.fn<WorkspaceRequest<'workspace:resolvePromptReference'>>()(request =>
  Effect.gen(function* () {
    const client = yield* ApplicationClient
    return yield* client('workspace:resolvePromptReference', request)
  }),
)
export const previewAtom = runtime.fn<PromptAttachment>()(request =>
  Effect.gen(function* () {
    const client = yield* ApplicationClient
    return yield* client('workspace:previewAttachment', request)
  }),
)

/**
 * The preview of one attachment (a data URL, or null when it has none), keyed by the attachment's JSON. Every reader of
 * the same attachment shares one read; it ends with its last reader.
 */
export const promptAttachmentPreviewQueryAtom = Atom.family((key: string) =>
  runtime.atom(
    Effect.flatMap(ApplicationClient, client =>
      client('workspace:previewAttachment', JSON.parse(key) as PromptAttachment),
    ),
  ),
)
type PromptAttachmentPreviewResult =
  ReturnType<typeof promptAttachmentPreviewQueryAtom> extends Atom.Atom<infer R> ? R : never
/** Stands in for an attachment whose preview is not wanted yet, so no read starts. */
export const idlePromptAttachmentPreviewAtom: Atom.Atom<PromptAttachmentPreviewResult> =
  Atom.make<PromptAttachmentPreviewResult>(AsyncResult.initial())

type SearchRequest = WorkspaceRequest<'workspace:searchPromptContext'>

/** One prompt context search per request, keyed by the request's JSON. */
export const promptContextSearchAtom = Atom.family((key: string) =>
  ApplicationClient.query('workspace:searchPromptContext', JSON.parse(key) as SearchRequest, {
    serializationKey: `prompt-context-search:${key}`,
  }),
)
type PromptContextSearchResult = ReturnType<typeof promptContextSearchAtom> extends Atom.Atom<infer R> ? R : never
export const idlePromptContextSearchAtom: Atom.Atom<PromptContextSearchResult> = Atom.make<PromptContextSearchResult>(
  AsyncResult.initial(),
)

/** The sequence of the latest Run queued in one Conversation, from the window's event projection. */
const latestUserMessageSequenceAtom = Atom.family((key: string) =>
  Atom.readable(get => {
    const [taskId, conversationId] = JSON.parse(key) as readonly [TaskId, ConversationId]
    const transcript = get(workspaceProjectionAtom).tasks[taskId]?.transcript ?? []
    return [...transcript].reverse().find(event => {
      if (event.kind !== 'runQueued') return false
      const identity = decodeUnknownOptionStructConversationIdConversationId(event.data)
      return identity._tag === 'Some' && identity.value.conversationId === conversationId
    })?.sequence
  }),
)

export const promptHistoryKey = (taskId: TaskId, conversationId: ConversationId): string =>
  JSON.stringify([taskId, conversationId])

/**
 * The Conversation's recent user messages, keyed by `promptHistoryKey`. It rereads whenever a new Run is queued in the
 * Conversation, keeping the previous page meanwhile.
 */
export const promptHistoryAtom = Atom.family((key: string) => {
  const [, conversationId] = JSON.parse(key) as readonly [TaskId, ConversationId]
  const request: WorkspaceRequest<'workspace:readConversationPage'> = {
    conversationId,
    afterSequence: 0,
    direction: 'backward',
    limit: 100,
  }
  return runtime.atom(get => {
    get(latestUserMessageSequenceAtom(key))
    return Effect.flatMap(ApplicationClient, client => client('workspace:readConversationPage', request))
  })
})

const STORAGE_KEY = 'watchtower.workspace.prompt-attachments.v1'
const entrySchema = Schema.Struct({ items: promptAttachmentsSchema, updatedAt: Schema.Number })
const storageSchema = Schema.Record(Schema.String, entrySchema)
export type PromptAttachmentEntries = Schema.Schema.Type<typeof storageSchema>

/** Drafts with attachments, newest first: at most 41, none older than 60 days. */
export function retainedPromptAttachments(entries: PromptAttachmentEntries): PromptAttachmentEntries {
  return Object.fromEntries(
    Object.entries(entries)
      .filter(([, value]) => value.items.length && Date.now() - value.updatedAt < 60 * 24 * 60 * 60 * 1000)
      .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
      .slice(0, 41),
  )
}

/**
 * Each draft's attachments, kept in storage. The first read decodes and prunes the stored entries; every write keeps
 * the value and stores it in the same step, so nothing hydrates it from an effect.
 */
export const promptAttachmentEntriesAtom = Atom.keepAlive(
  Atom.writable(
    get => retainedPromptAttachments(readPersisted(get(persistedStorageAtom), STORAGE_KEY, storageSchema, {})),
    (context, entries: PromptAttachmentEntries) => {
      context.setSelf(entries)
      writePersisted(context.get(persistedStorageAtom), STORAGE_KEY, storageSchema, entries)
    },
  ),
)
