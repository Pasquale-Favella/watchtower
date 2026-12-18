import type { ConversationId } from '@watchtower/shared/schemas/workspace'
import type {
  WorkspaceConversationPage,
  WorkspaceConversationPageItem,
  WorkspacePayloadPage,
  WorkspacePayloadReference,
} from '@watchtower/shared/schemas/workspace-store'
import { RpcClientError } from 'effect/rpc/RpcClientError'

import { nextConversationRequest, type WorkspaceRequest } from '../lib.js'
import {
  canonicalPayload,
  conversationCatchupRequest,
  decodeConversationPayload,
  mergeConversationItems,
} from './conversation-view.js'
import {
  createPayloadCache,
  MAX_DISPLAY_PAYLOAD_BYTES,
  type PayloadCache,
  payloadExceedsDisplayLimit,
  rememberPayload,
} from './payload-cache.js'

/** Pure state for one mounted Conversation transcript and its on-demand payloads. The atoms in atoms.ts drive it. */

export const TRANSCRIPT_PAGE_SIZE = 100
export const PAYLOAD_CHUNK_SIZE = 65_536

export type TranscriptPageRequest = WorkspaceRequest<'workspace:readConversationPage'>

/** One mounted view of a Conversation: its pages and payloads start fresh for every mount, as component state did. */
export function conversationInstanceKey(conversationId: ConversationId, instance: string): string {
  return JSON.stringify([conversationId, instance])
}

export function conversationIdOfInstanceKey(key: string): ConversationId {
  return (JSON.parse(key) as readonly [ConversationId, string])[0]
}

/** Mirrors `remoteErrorOf`'s messages, so a read failure reads the same as it does through a query slot. */
export function readFailureMessage(error: unknown): string {
  if (error instanceof RpcClientError) return 'Application connection unavailable. Reconnecting.'
  return error instanceof Error ? error.message : 'Unable to load data. Try again.'
}

export interface ConversationTranscript {
  readonly items: readonly WorkspaceConversationPageItem[]
  /** Highest sequence the loaded pages cover; catch-up reads start after it. */
  readonly highWatermark: number
  /** Cursor of the next older page; null before the tail page lands and once the oldest page is loaded. */
  readonly olderRequest: TranscriptPageRequest | null
  /** The page being read, kept while its read fails so it can be retried; null when idle. */
  readonly activeRequest: TranscriptPageRequest | null
  /** The last page read has landed and no new read (catch-up or older page) has started since. */
  readonly settled: boolean
  readonly failure: { readonly error: unknown } | null
}

export function initialTranscript(conversationId: ConversationId): ConversationTranscript {
  return {
    items: [],
    highWatermark: 0,
    olderRequest: null,
    activeRequest: { conversationId, afterSequence: 0, direction: 'backward', limit: TRANSCRIPT_PAGE_SIZE },
    settled: false,
    failure: null,
  }
}

/** Older pages prepend and fix the cursor; forward pages advance the watermark and continue until drained. */
export function landTranscriptPage(
  state: ConversationTranscript,
  request: TranscriptPageRequest,
  page: WorkspaceConversationPage,
): ConversationTranscript {
  const nextRequest = nextConversationRequest(request, page)
  const items = mergeConversationItems(state.items, page.items)
  if (request.direction === 'backward')
    return {
      items,
      highWatermark: request.beforeSequence === undefined ? page.highWatermark : state.highWatermark,
      olderRequest: nextRequest,
      activeRequest: null,
      settled: true,
      failure: null,
    }
  return {
    ...state,
    items,
    highWatermark: request.throughSequence ?? page.highWatermark,
    activeRequest: nextRequest,
    settled: true,
    failure: null,
  }
}

/** What an idle transcript reads next: an older page the reader asked for, else events past its watermark. */
export function nextIdleTranscriptRequest(
  state: ConversationTranscript,
  conversationId: ConversationId,
  liveWatermark: number,
  olderAsked: boolean,
): TranscriptPageRequest | null {
  if (olderAsked && state.olderRequest !== null) return state.olderRequest
  return conversationCatchupRequest(conversationId, state.highWatermark, liveWatermark, false, TRANSCRIPT_PAGE_SIZE)
}

/** Asking for an older page is a no-op when none is left or one is already loading. */
export function canAskOlderPage(state: ConversationTranscript): boolean {
  return state.olderRequest !== null && state.activeRequest?.direction !== 'backward'
}

export type ResolvedPayload = ReturnType<typeof decodeConversationPayload>

export interface PayloadResult {
  readonly key: string
  readonly owner: string
  readonly value: ResolvedPayload
  readonly error: string | null
}

export interface PayloadTarget {
  readonly reference: WorkspacePayloadReference
  readonly owner: string
}

export interface ConversationPayloads {
  /** The payload most recently asked for; the load-content button of that payload shows progress. */
  readonly active: PayloadTarget | null
  readonly results: PayloadCache<PayloadResult>
}

export const initialConversationPayloads = (): ConversationPayloads => ({ active: null, results: createPayloadCache() })

export function payloadReferenceKey(reference: WorkspacePayloadReference): string {
  return `${reference.kind}:${reference.id}:${reference.digest}`
}

export function payloadCacheKey(owner: string, key: string): string {
  return `${owner}|${key}`
}

export interface PayloadOutcome {
  readonly value: ResolvedPayload
  readonly error: string | null
  /** Serialized bytes charged to the per-Conversation cache; failures cost nothing. */
  readonly bytes: number
}

export const payloadFailure = (error: string): PayloadOutcome => ({ value: null, error, bytes: 0 })

export function rememberPayloadOutcome(
  payloads: ConversationPayloads,
  target: PayloadTarget,
  outcome: PayloadOutcome,
): ConversationPayloads {
  const key = payloadReferenceKey(target.reference)
  const cacheKey = payloadCacheKey(target.owner, key)
  const result: PayloadResult = { key, owner: target.owner, value: outcome.value, error: outcome.error }
  return { ...payloads, results: rememberPayload(payloads.results, cacheKey, result, outcome.bytes, cacheKey) }
}

export interface PayloadAssembly {
  readonly json: string
  readonly bytes: number
}

export type PayloadChunkStep =
  | { readonly _tag: 'failed'; readonly error: string }
  | { readonly _tag: 'more'; readonly assembly: PayloadAssembly; readonly afterOffset: number }
  | { readonly _tag: 'complete'; readonly assembly: PayloadAssembly }

/** Appends one chunk, enforcing the display limit and the advertised length before anything is parsed. */
export function appendPayloadChunk(assembly: PayloadAssembly, page: WorkspacePayloadPage): PayloadChunkStep {
  const chunkBytes = new TextEncoder().encode(page.json).byteLength
  if (payloadExceedsDisplayLimit(assembly.bytes, chunkBytes, page.total, MAX_DISPLAY_PAYLOAD_BYTES))
    return { _tag: 'failed', error: 'Full content exceeds the 8 MiB individual display limit.' }
  if (page.total < 0 || assembly.json.length + page.json.length > page.total)
    return { _tag: 'failed', error: 'Payload length did not match its reference.' }
  const next = { json: assembly.json + page.json, bytes: assembly.bytes + chunkBytes }
  if (page.nextAfterOffset !== null) return { _tag: 'more', assembly: next, afterOffset: page.nextAfterOffset }
  if (next.json.length !== page.total) return { _tag: 'failed', error: 'Payload was incomplete.' }
  return { _tag: 'complete', assembly: next }
}

/** The canonical bytes whose SHA-256 must equal the reference digest, or null when the JSON does not parse. */
export function canonicalPayloadBytes(json: string): Uint8Array<ArrayBuffer> | null {
  try {
    return new TextEncoder().encode(canonicalPayload(JSON.parse(json)))
  } catch {
    return null
  }
}

export function verifiedPayloadOutcome(
  reference: WorkspacePayloadReference,
  assembly: PayloadAssembly,
  digest: ArrayBuffer,
): PayloadOutcome {
  const actual = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
  if (actual !== reference.digest) return payloadFailure('Payload digest did not match its reference.')
  const value = decodeConversationPayload(reference, assembly.json)
  return value
    ? { value, error: null, bytes: assembly.bytes }
    : payloadFailure('Payload type or identity did not match its reference.')
}
