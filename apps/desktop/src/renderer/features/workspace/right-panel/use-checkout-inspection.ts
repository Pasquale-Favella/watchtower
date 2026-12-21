import { useAtomValue } from '@effect/atom-react'
import { CheckoutInspectionRpcError } from '@watchtower/shared/rpc/checkout-inspection'
import type {
  CheckoutBranchList,
  CheckoutScope,
  DiffSource,
  DiffSourceSelector,
  DirectoryListing,
  FileContent,
  FilePatch,
} from '@watchtower/shared/schemas/checkout-inspection'
import * as Cause from 'effect/Cause'
import * as Exit from 'effect/Exit'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import { RpcClientError } from 'effect/rpc/RpcClientError'
import * as Schema from 'effect/Schema'

import { remoteOfWith } from '@/renderer/platform/hooks/use-remote-query.js'
import { type Remote, type RemoteError, remoteLoading } from '@/renderer/platform/lib/remote.js'

import {
  checkoutFileKey,
  type CheckoutFileRead,
  checkoutFileReadAtom,
  lastCheckoutFileReadAtom,
} from './checkout-file-atoms.js'
import {
  checkoutBranchesQueryAtom,
  checkoutDiffPreviewQueryAtom,
  checkoutDirectoryQueryAtom,
  checkoutFilePatchQueryAtom,
  type CheckoutReadAtom,
} from './checkout-inspection-atoms.js'

const isCheckoutInspectionRpcError = Schema.is(CheckoutInspectionRpcError)

/** Why a checkout read failed: the displayable message, and the RPC failure code the view can branch on. */
export interface InspectionFailure extends RemoteError {
  readonly _tag: 'InspectionFailure'
  /** The RPC failure code, or null for transport and unexpected failures. */
  readonly code: CheckoutInspectionRpcError['code'] | null
}

/** One checkout read as the panels render it; its error keeps the RPC failure code. */
export type InspectionRemote<Value> = Remote<Value, InspectionFailure>

export function describeInspectionFailure(error: unknown): InspectionFailure {
  if (isCheckoutInspectionRpcError(error))
    return { _tag: 'InspectionFailure', kind: 'failed', code: error.code, message: error.message }
  if (error instanceof RpcClientError)
    return {
      _tag: 'InspectionFailure',
      kind: 'disconnected',
      code: null,
      message: 'Application connection unavailable. Reconnecting.',
    }
  return {
    _tag: 'InspectionFailure',
    kind: 'failed',
    code: null,
    message: 'Unable to inspect the checkout. Try again.',
  }
}

const idleReadAtom: CheckoutReadAtom<never> = Atom.make(AsyncResult.initial<never, unknown>())

function failureOf<Value>(failure: AsyncResult.Failure<Value, unknown>): InspectionFailure {
  return describeInspectionFailure(Cause.squash(failure.cause))
}

/** Folds a read into the panel's `Remote`: a reread keeps the previous data, and a failed reread keeps it as stale. */
export function inspectionRemote<Value>(result: AsyncResult.AsyncResult<Value, unknown>): InspectionRemote<Value> {
  return remoteOfWith(result, failureOf)
}

/** Reads one request of a checkout read family; `null` reads nothing and stays loading. */
export function useCheckoutRead<Request, Value>(
  family: (key: string) => CheckoutReadAtom<Value>,
  request: Request | null,
): InspectionRemote<Value> {
  const result = useAtomValue(request === null ? idleReadAtom : family(JSON.stringify(request)))
  return request === null ? remoteLoading : inspectionRemote(result)
}

export function useCheckoutDiffPreview(scope: CheckoutScope, source: DiffSourceSelector): InspectionRemote<DiffSource> {
  return useCheckoutRead(checkoutDiffPreviewQueryAtom, { ...scope, source })
}

export interface FilePatchTarget {
  readonly source: DiffSourceSelector
  readonly path: string
  readonly previousPath?: string | undefined
  readonly includeContents?: boolean | undefined
  readonly contextLines?: number | undefined
}

export function useCheckoutFilePatch(
  scope: CheckoutScope,
  target: FilePatchTarget | null,
): InspectionRemote<FilePatch> {
  return useCheckoutRead(checkoutFilePatchQueryAtom, target === null ? null : { ...scope, ...target })
}

/** The checkout's branches while `enabled` (the picker is open); loading until then. */
export function useCheckoutBranches(scope: CheckoutScope, enabled: boolean): InspectionRemote<CheckoutBranchList> {
  return useCheckoutRead(checkoutBranchesQueryAtom, enabled ? scope : null)
}

export function useCheckoutDirectory(scope: CheckoutScope, path: string): InspectionRemote<DirectoryListing> {
  return useCheckoutRead(checkoutDirectoryQueryAtom, { ...scope, path, includeIgnored: true })
}

type FileReadAtom = Atom.Atom<AsyncResult.AsyncResult<FileContent, unknown>>

const idleFileReadAtom = Atom.make(AsyncResult.initial<FileContent, unknown>())
const noLastFileReadAtom = Atom.make<CheckoutFileRead | null>(null)

/** A remounted file's last settled read, shown while its own read runs. */
function lastFileRead(read: CheckoutFileRead, refreshing: boolean): InspectionRemote<FileContent> {
  return Exit.isSuccess(read)
    ? { _tag: 'Ready', data: read.value, refreshing, staleError: null }
    : { _tag: 'Failed', error: describeInspectionFailure(Cause.squash(read.cause)) }
}

/**
 * Reads one file of the checkout. A refresh keeps the file's current read on screen until the reread settles (a failed
 * reread keeps it as stale), and a remounted file shows its last read (from any panel) until its own read settles; a
 * new file starts loading. `null` reads nothing and stays loading.
 */
export function useCheckoutFileContent(scope: CheckoutScope, path: string | null): InspectionRemote<FileContent> {
  const readAtom: FileReadAtom = path === null ? idleFileReadAtom : checkoutFileReadAtom(checkoutFileKey(scope, path))
  const read = useAtomValue(readAtom)
  const last = useAtomValue(path === null ? noLastFileReadAtom : lastCheckoutFileReadAtom(checkoutFileKey(scope, path)))
  return path === null ? remoteLoading : fileContentRemote(read, last)
}

/** A file's read, or its last settled read (from any panel) while its own first read runs. */
export function fileContentRemote(
  read: AsyncResult.AsyncResult<FileContent, unknown>,
  last: CheckoutFileRead | null,
): InspectionRemote<FileContent> {
  if (read._tag !== 'Initial' || last === null) return inspectionRemote(read)
  return lastFileRead(last, read.waiting)
}
