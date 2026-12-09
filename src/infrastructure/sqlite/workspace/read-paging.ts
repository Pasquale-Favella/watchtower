import * as Effect from 'effect/Effect'
import * as Predicate from 'effect/Predicate'
import * as Schema from 'effect/Schema'

import { fingerprint } from '@/infrastructure/sqlite/workspace/receipts.js'
import { encode, safeError } from '@/infrastructure/sqlite/workspace/store-support.js'
import {
  WORKSPACE_STORE_READ_BYTE_CAPACITY,
  workspaceEntityPageOptionsSchema,
  type WorkspacePayloadReference,
  type WorkspaceReadPageOptions,
  workspaceReadPageOptionsSchema,
  WorkspaceStoreError,
} from '@/shared/schemas/workspace-store.js'

export const decodeReadOptions = (options: WorkspaceReadPageOptions = {}) =>
  Schema.decodeUnknownEffect(workspaceReadPageOptionsSchema)(options).pipe(
    Effect.map(options => ({ afterPosition: options.afterPosition ?? 0, limit: options.limit ?? 20 })),
    Effect.mapError(() => safeError('invalid-data', 'Workspace read cursor or limit is invalid')),
  )

export function boundedItems<A>(items: ReadonlyArray<A>, byteBudget: number, atLeastOne = false): Array<A> {
  const selected: Array<A> = []
  let bytes = 1024
  for (const item of items) {
    const size = Buffer.byteLength(encode(item), 'utf8') + 1
    if (bytes + size > byteBudget && (!atLeastOne || selected.length > 0)) break
    selected.push(item)
    bytes += size
  }
  return selected
}

export function readPage<A extends { readonly position: number }>(
  items: ReadonlyArray<A>,
  total: number,
  remaining: number,
) {
  const selected = boundedItems(items, 1536 * 1024, true)
  const truncated = remaining > selected.length
  return {
    items: selected,
    total,
    truncated,
    nextAfterPosition: truncated ? (selected[selected.length - 1]?.position ?? null) : null,
  }
}

function preview(value: unknown, depth = 0): unknown {
  if (Predicate.isString(value)) return value.slice(0, 256)
  if (Array.isArray(value)) return depth < 6 ? value.slice(0, 4).map(item => preview(item, depth + 1)) : []
  if (Predicate.isObject(value))
    return depth < 6
      ? Object.fromEntries(
          Object.entries(value)
            .slice(0, 16)
            .map(([key, item]) => [key, preview(item, depth + 1)]),
        )
      : {}
  return value
}

export function summarize<A extends object>(
  value: A,
  kind: WorkspacePayloadReference['kind'],
  id: string,
  byteLimit = 1024 * 1024,
): A & {
  readonly payloadTruncated?: true
  readonly payloadRef?: WorkspacePayloadReference
} {
  if (Buffer.byteLength(encode(value), 'utf8') <= byteLimit) return value
  return {
    ...(preview(value) as A),
    ...Object.fromEntries(
      Object.entries(value).filter(([key]) =>
        ['id', 'projectId', 'taskId', 'runId', 'conversationId', 'checkoutId'].includes(key),
      ),
    ),
    payloadTruncated: true,
    payloadRef: { kind, id, digest: fingerprint(value) },
  }
}

export const decodeEntityPageOptions = (options: unknown) =>
  Schema.decodeUnknownEffect(workspaceEntityPageOptionsSchema)(options ?? {}).pipe(
    Effect.map(value => ({ afterId: value.afterId ?? '', limit: value.limit ?? 20 })),
    Effect.mapError(() => safeError('invalid-data', 'Workspace entity cursor or limit is invalid')),
  )

export const appendEntityPageItem = Effect.fnUntraced(function* <A extends { readonly id: string }>(
  items: Array<A>,
  item: A,
  total: number,
  entity: 'Project' | 'Task',
): Effect.fn.Return<boolean, WorkspaceStoreError> {
  const candidate = [...items, item]
  if (
    Buffer.byteLength(JSON.stringify({ items: candidate, total, nextAfterId: item.id }), 'utf8') >
    WORKSPACE_STORE_READ_BYTE_CAPACITY
  ) {
    if (items.length === 0)
      return yield* Effect.fail(safeError('invalid-data', `Stored ${entity} exceeds the read page byte limit`))
    return false
  }
  items.push(item)
  return true
})
