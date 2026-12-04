import { useAtomValue } from '@effect/atom-react'
import * as Cause from 'effect/Cause'
import * as Exit from 'effect/Exit'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import { RpcClientError } from 'effect/rpc/RpcClientError'
import * as Schema from 'effect/Schema'
import { useEffect, useEffectEvent, useState } from 'react'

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

import { settleWhileLive } from '../settle-while-live.js'
import { useWorkspaceOperation } from '../use-workspace-operation.js'
import {
  checkoutFileKey,
  type CheckoutFileRead,
  checkoutFileReadAtom,
  checkoutFileReadKey,
  lastCheckoutFileReadAtom,
} from './checkout-file-atoms.js'
import {
  checkoutBranchesAtom,
  checkoutDiffPreviewAtom,
  checkoutFilePatchAtom,
  checkoutListEntriesAtom,
} from './checkout-inspection-atoms.js'
import { useCheckoutRevision } from './use-checkout-refresh.js'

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
  if (Schema.is(CheckoutInspectionRpcError)(error)) return { code: error.code, message: error.message }
  if (error instanceof RpcClientError)
    return { code: null, message: 'Application connection unavailable. Reconnecting.' }
  return { code: null, message: 'Unable to inspect the checkout. Try again.' }
}

interface Settled<Value> {
  readonly identity: string
  readonly data: Value | null
  readonly error: InspectionFailure | null
}

/**
 * Loads one request identity. A new checkout revision re-runs the load for the same identity while the
 * previous result stays on screen, so a focus refresh does not blank the panel.
 */
function useInspectionQuery<Value>(
  identity: string | null,
  revision: number,
  load: () => Promise<Value>,
): InspectionState<Value> {
  const startLoad = useEffectEvent(load)
  const [settled, setSettled] = useState<Settled<Value> | null>(null)
  useEffect(() => {
    if (identity === null) return
    let active = true
    settleWhileLive(
      startLoad(),
      () => active,
      data => setSettled({ identity, data, error: null }),
      error => setSettled({ identity, data: null, error: describeInspectionFailure(error) }),
    )
    return () => {
      active = false
    }
  }, [identity, revision])
  if (identity === null) return { data: null, error: null, loading: false }
  if (settled === null || settled.identity !== identity) return { data: null, error: null, loading: true }
  return { data: settled.data, error: settled.error, loading: false }
}

export function useCheckoutDiffPreview(scope: CheckoutScope, source: DiffSourceSelector): InspectionState<DiffSource> {
  const revision = useCheckoutRevision(scope)
  const execute = useWorkspaceOperation(checkoutDiffPreviewAtom)
  const identity = JSON.stringify(['diff', scope, source])
  return useInspectionQuery(identity, revision, () => execute({ ...scope, source }))
}

export interface FilePatchTarget {
  readonly source: DiffSourceSelector
  readonly path: string
  readonly previousPath?: string | undefined
  readonly includeContents?: boolean | undefined
  readonly contextLines?: number | undefined
}

export function useCheckoutFilePatch(scope: CheckoutScope, target: FilePatchTarget | null): InspectionState<FilePatch> {
  const revision = useCheckoutRevision(scope)
  const execute = useWorkspaceOperation(checkoutFilePatchAtom)
  const identity = target === null ? null : JSON.stringify(['patch', scope, target])
  return useInspectionQuery(identity, revision, () => {
    if (target === null) return Promise.reject(new Error('No file selected'))
    return execute({ ...scope, ...target })
  })
}

export function useCheckoutBranches(scope: CheckoutScope, enabled: boolean): InspectionState<CheckoutBranchList> {
  const revision = useCheckoutRevision(scope)
  const execute = useWorkspaceOperation(checkoutBranchesAtom)
  const identity = enabled ? JSON.stringify(['branches', scope]) : null
  return useInspectionQuery(identity, revision, () => execute(scope))
}

export function useCheckoutDirectory(scope: CheckoutScope, path: string): InspectionState<DirectoryListing> {
  const revision = useCheckoutRevision(scope)
  const execute = useWorkspaceOperation(checkoutListEntriesAtom)
  const identity = JSON.stringify(['directory', scope, path])
  return useInspectionQuery(identity, revision, () => execute({ ...scope, path, includeIgnored: true }))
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
 * Reads one file for the checkout's current revision. A new revision keeps the file's last read on screen until its own
 * read settles, so a focus refresh does not blank the panel; a new file starts loading.
 */
export function useCheckoutFileContent(scope: CheckoutScope, path: string | null): InspectionState<FileContent> {
  const revision = useCheckoutRevision(scope)
  const readAtom: FileReadAtom =
    path === null ? idleFileReadAtom : checkoutFileReadAtom(checkoutFileReadKey(scope, path, revision))
  const read = useAtomValue(readAtom)
  const last = useAtomValue(path === null ? noLastFileReadAtom : lastCheckoutFileReadAtom(checkoutFileKey(scope, path)))
  if (path === null) return { data: null, error: null, loading: false }
  if (read._tag === 'Success') return { data: read.value, error: null, loading: false }
  if (read._tag === 'Failure') return settledFileRead(Exit.failCause(read.cause))
  return last === null ? { data: null, error: null, loading: true } : settledFileRead(last)
}
