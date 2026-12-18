import { BroadcastChannel } from 'node:worker_threads'

import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import type * as SchemaIssue from 'effect/SchemaIssue'

import { errorCodeFor } from '@watchtower/shared/logging'

/**
 * Why the workspace worker answered a request with a generic error. The wire error stays fixed and carries no cause,
 * so the worker reports the cause here, once, for the Operational log. Every field is fixed vocabulary, an error class
 * name, or a schema path built from field names: never a value, SQL text or user text.
 */
export interface WorkspaceWorkerFailure {
  /** The RPC tag of the request. */
  readonly op: string
  readonly kind: 'response-encode' | 'response-limit' | 'store-error' | 'defect'
  /** The store error code, or the error class of an unknown failure. */
  readonly code: string
  /** The class of the underlying cause, the schema issue at its leaf, or the SQLite result name. */
  readonly label?: string | undefined
  /** The schema path of a schema issue. */
  readonly location?: string | undefined
  /** The response size in bytes, for a response over the limit. */
  readonly count?: number | undefined
}

/** The channel a workspace worker reports its failures on. The main process listens to it and logs each one. */
export const WORKSPACE_WORKER_FAILURE_CHANNEL = 'watchtower:workspace-worker-failure'

const failureKinds = ['response-encode', 'response-limit', 'store-error', 'defect'] as const

const workspaceWorkerFailureSchema = Schema.Struct({
  op: Schema.String,
  kind: Schema.Literals(failureKinds),
  code: Schema.String,
  label: Schema.optional(Schema.String),
  location: Schema.optional(Schema.String),
  count: Schema.optional(Schema.Number),
})
const decodeWorkspaceWorkerFailure = Schema.decodeUnknownOption(workspaceWorkerFailureSchema)

const SAFE_KEY = /^[A-Za-z_$][\w$-]{0,63}$/

const pathPart = (part: PropertyKey): string =>
  typeof part === 'number' ? `[${part}]` : typeof part === 'string' && SAFE_KEY.test(part) ? part : '[key]'

/** The first leaf of an issue and the path to it. Only the leaf's tag is kept: its message can quote the input. */
function firstLeaf(
  issue: SchemaIssue.Issue,
  path: ReadonlyArray<PropertyKey> = [],
): { readonly path: ReadonlyArray<PropertyKey>; readonly tag: string } {
  switch (issue._tag) {
    case 'Pointer':
      return firstLeaf(issue.issue, [...path, ...issue.path])
    case 'Encoding':
    case 'Filter':
      return firstLeaf(issue.issue, path)
    case 'Composite':
    case 'AnyOf': {
      const first = issue.issues[0]
      return first ? firstLeaf(first, path) : { path, tag: issue._tag }
    }
    default:
      return { path, tag: issue._tag }
  }
}

/** The SQLite result name ('database is locked', ...) of a native error somewhere in a cause chain. */
function sqliteResult(value: unknown, depth = 0): string | undefined {
  if (depth > 4 || value === null || typeof value !== 'object') return undefined
  const errstr = (value as { readonly errstr?: unknown }).errstr
  if (typeof errstr === 'string' && errstr.length <= 64) return errstr
  return sqliteResult((value as { readonly cause?: unknown }).cause, depth + 1)
}

/** Describes a cause with fixed vocabulary only. */
export function describeWorkspaceFailureCause(
  cause: unknown,
): Pick<WorkspaceWorkerFailure, 'code' | 'label' | 'location'> {
  if (Schema.isSchemaError(cause)) {
    const leaf = firstLeaf(cause.issue)
    return {
      code: 'schema',
      label: leaf.tag,
      ...(leaf.path.length > 0 ? { location: leaf.path.map(pathPart).join('.') } : {}),
    }
  }
  const result = sqliteResult(cause)
  const tag =
    cause !== null && typeof cause === 'object' && typeof (cause as { readonly _tag?: unknown })._tag === 'string'
      ? (cause as { readonly _tag: string })._tag
      : undefined
  return { code: errorCodeFor(cause), ...((result ?? tag) ? { label: result ?? tag } : {}) }
}

/**
 * Reports a failure from the worker thread. Never throws: a report that cannot be sent is dropped. A channel kept open
 * would hold the worker's event loop, so each report opens and closes its own.
 */
export function reportWorkspaceWorkerFailure(failure: WorkspaceWorkerFailure): void {
  try {
    const channel = new BroadcastChannel(WORKSPACE_WORKER_FAILURE_CHANNEL)
    try {
      channel.postMessage(failure)
    } finally {
      channel.close()
    }
  } catch {
    /* a diagnostic must never fail the request it describes */
  }
}

const logFailure = (failure: WorkspaceWorkerFailure) =>
  Effect.logWarning('workspace-worker.request-failed').pipe(
    Effect.annotateLogs({
      event: 'workspace-worker.request-failed',
      context: 'worker',
      op: failure.op,
      kind: failure.kind,
      code: failure.code,
      ...(failure.label === undefined ? {} : { label: failure.label }),
      ...(failure.location === undefined ? {} : { location: failure.location }),
      ...(failure.count === undefined ? {} : { count: failure.count }),
    }),
  )

/**
 * Logs every failure a workspace worker of this process reports, through the loggers of the scope that listens. The
 * channel is unreferenced, so it never keeps the process alive, and it closes with the scope.
 */
export const listenForWorkspaceWorkerFailures = Effect.gen(function* () {
  // A burst beyond this many unlogged reports drops the newest: the log needs the first cause, not every repeat.
  const reports = yield* Queue.dropping<WorkspaceWorkerFailure>(64)
  const channel = yield* Effect.acquireRelease(
    Effect.sync(() => new BroadcastChannel(WORKSPACE_WORKER_FAILURE_CHANNEL)),
    channel => Effect.sync(() => channel.close()),
  )
  channel.unref()
  channel.onmessage = (message: unknown) => {
    const failure = decodeWorkspaceWorkerFailure((message as { readonly data?: unknown } | null)?.data)
    if (failure._tag === 'Some') Queue.offerUnsafe(reports, failure.value)
  }
  yield* Effect.forkScoped(Effect.forever(Effect.flatMap(Queue.take(reports), logFailure)))
})
