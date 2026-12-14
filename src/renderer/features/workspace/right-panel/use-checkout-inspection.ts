import { useAtomValue } from '@effect/atom-react'
import * as Cause from 'effect/Cause'
import * as Exit from 'effect/Exit'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import { RpcClientError } from 'effect/rpc/RpcClientError'
import * as Schema from 'effect/Schema'

import { CheckoutInspectionRpcError } from '@/shared/rpc/checkout-inspection.js'
import type {
  CheckoutBranchList,
  CheckoutScope,
  DiffSource,
  DiffSourceSelector,
  DirectoryListing,
  FileContent,
  FilePatch,
} from '@/shared/schemas/checkout-inspection.js'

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

export interface InspectionFailure {
  /** The RPC failure code, or null for transport and unexpected failures. */
  readonly code: string | null
  readonly message: string
}

export interface InspectionState<Value> {
  readonly data: Value | null
  readonly error: InspectionFailure | null
  /** True until the first result for this request arrives. Revalidation keeps the previous data visible. */
  readonly loading: boolean
}

export function describeInspectionFailure(error: unknown): InspectionFailure {
  if (isCheckoutInspectionRpcError(error)) return { code: error.code, message: error.message }
  if (error instanceof RpcClientError)
    return { code: null, message: 'Application connection unavailable. Reconnecting.' }
  return { code: null, message: 'Unable to inspect the checkout. Try again.' }
}

const idleReadAtom: CheckoutReadAtom<never> = Atom.make(AsyncResult.initial<never, unknown>())
const IDLE: InspectionState<never> = { data: null, error: null, loading: false }

/** Folds a read into the panel's state: a reread keeps the previous data, and a failure replaces it. */
export function inspectionState<Value>(result: AsyncResult.AsyncResult<Value, unknown>): InspectionState<Value> {
  if (result._tag === 'Initial') return { data: null, error: null, loading: true }
  if (result._tag === 'Success') return { data: result.value, error: null, loading: false }
  return { data: null, error: describeInspectionFailure(Cause.squash(result.cause)), loading: false }
}

/** Reads one request of a checkout read family; `null` reads nothing. */
export function useCheckoutRead<Request, Value>(
  family: (key: string) => CheckoutReadAtom<Value>,
  request: Request | null,
): InspectionState<Value> {
  const result = useAtomValue(request === null ? idleReadAtom : family(JSON.stringify(request)))
  return request === null ? IDLE : inspectionState(result)
}

export function useCheckoutDiffPreview(scope: CheckoutScope, source: DiffSourceSelector): InspectionState<DiffSource> {
  return useCheckoutRead(checkoutDiffPreviewQueryAtom, { ...scope, source })
}

export interface FilePatchTarget {
  readonly source: DiffSourceSelector
  readonly path: string
  readonly previousPath?: string | undefined
  readonly includeContents?: boolean | undefined
  readonly contextLines?: number | undefined
}

export function useCheckoutFilePatch(scope: CheckoutScope, target: FilePatchTarget | null): InspectionState<FilePatch> {
  return useCheckoutRead(checkoutFilePatchQueryAtom, target === null ? null : { ...scope, ...target })
}

export function useCheckoutBranches(scope: CheckoutScope, enabled: boolean): InspectionState<CheckoutBranchList> {
  return useCheckoutRead(checkoutBranchesQueryAtom, enabled ? scope : null)
}

export function useCheckoutDirectory(scope: CheckoutScope, path: string): InspectionState<DirectoryListing> {
  return useCheckoutRead(checkoutDirectoryQueryAtom, { ...scope, path, includeIgnored: true })
}

type FileReadAtom = Atom.Atom<AsyncResult.AsyncResult<FileContent, unknown>>

const idleFileReadAtom = Atom.make(AsyncResult.initial<FileContent, unknown>())
const noLastFileReadAtom = Atom.make<CheckoutFileRead | null>(null)

function settledFileRead(read: CheckoutFileRead): InspectionState<FileContent> {
  return Exit.isSuccess(read)
    ? { data: read.value, error: null, loading: false }
    : { data: null, error: describeInspectionFailure(Cause.squash(read.cause)), loading: false }
}

/**
 * Reads one file of the checkout. A refresh keeps the file's current read on screen until the reread settles, and a
 * remounted file shows its last read (from any panel) until its own read settles; a new file starts loading.
 */
export function useCheckoutFileContent(scope: CheckoutScope, path: string | null): InspectionState<FileContent> {
  const readAtom: FileReadAtom = path === null ? idleFileReadAtom : checkoutFileReadAtom(checkoutFileKey(scope, path))
  const read = useAtomValue(readAtom)
  const last = useAtomValue(path === null ? noLastFileReadAtom : lastCheckoutFileReadAtom(checkoutFileKey(scope, path)))
  if (path === null) return { data: null, error: null, loading: false }
  if (read._tag === 'Success') return { data: read.value, error: null, loading: false }
  if (read._tag === 'Failure') return settledFileRead(Exit.failCause(read.cause))
  return last === null ? { data: null, error: null, loading: true } : settledFileRead(last)
}
