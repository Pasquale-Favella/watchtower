import type { ReactNode } from 'react'

import { DamagedLedgerPanel } from '@/renderer/components/blocks/DamagedLedgerPanel'
import { ErrorPanel } from '@/renderer/components/blocks/ErrorPanel'
import { LoadingRegion, SkeletonLines } from '@/renderer/components/blocks/skeletons'
import type { Remote } from '@/renderer/platform/lib/remote.js'

/** The small notice shown above stale data after a refresh failed. */
export function RefreshFailedNotice({ message }: { readonly message: string }) {
  return (
    <p role="status" className="text-destructive text-[11px]">
      Refresh failed: {message}
    </p>
  )
}

/**
 * The error of a read shown beside content that renders without it: the damaged-ledger state when the ledger is
 * unavailable, the shared error panel when the first read failed, a refresh-failed notice when the data is stale,
 * nothing otherwise. `stale` says content from earlier reads (a list
 * merged from previous pages) is still on screen, so a failed read reads as a failed refresh.
 */
export function RemoteNotice({
  remote,
  stale = false,
}: {
  readonly remote: Remote<unknown>
  readonly stale?: boolean
}) {
  const error = remote._tag === 'Failed' ? remote.error : remote._tag === 'Ready' ? remote.staleError : null
  if (error?.kind === 'ledger-unavailable') return <DamagedLedgerPanel />
  if (remote._tag === 'Failed')
    return stale ? (
      <RefreshFailedNotice message={remote.error.message} />
    ) : (
      <ErrorPanel message={remote.error.message} />
    )
  if (remote._tag === 'Ready' && remote.staleError !== null)
    return <RefreshFailedNotice message={remote.staleError.message} />
  return null
}

/**
 * Renders one remote read the same way everywhere: a labelled skeleton before the first value, the shared error panel
 * when the first read failed, and the data (with a refresh-failed notice when it is stale) once it is ready. A read the
 * usage ledger refused because it is damaged or being rebuilt shows the damaged-ledger state instead.
 */
export function RemoteBoundary<V>({
  remote,
  loadingLabel = 'Loading…',
  loading,
  children,
}: {
  readonly remote: Remote<V>
  /** Announced to assistive technology while the default skeleton shows. */
  readonly loadingLabel?: string
  /** Replaces the default skeleton before the first value. */
  readonly loading?: ReactNode
  readonly children: (data: V, refreshing: boolean) => ReactNode
}) {
  switch (remote._tag) {
    case 'Loading':
      return (
        loading ?? (
          <LoadingRegion label={loadingLabel}>
            <SkeletonLines />
          </LoadingRegion>
        )
      )
    case 'Failed':
      return remote.error.kind === 'ledger-unavailable' ? (
        <DamagedLedgerPanel />
      ) : (
        <ErrorPanel message={remote.error.message} />
      )
    case 'Ready':
      if (remote.staleError?.kind === 'ledger-unavailable') return <DamagedLedgerPanel />
      return (
        <>
          {remote.staleError !== null && <RefreshFailedNotice message={remote.staleError.message} />}
          {children(remote.data, remote.refreshing)}
        </>
      )
  }
}
