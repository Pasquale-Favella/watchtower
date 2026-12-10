import { ErrorPanel } from '@/renderer/components/blocks/ErrorPanel'
import { RefreshFailedNotice } from '@/renderer/components/blocks/RemoteBoundary'

/**
 * Shows a blocking error before the first payload and a small notice when stale data remains visible. For a
 * `QuerySnapshot` caller; a `Remote` renders through `RemoteBoundary`, which shows the same two states.
 */
export function QueryErrorNotice({
  error,
  hasData,
}: {
  error: string | null
  hasData: boolean
}): React.JSX.Element | null {
  if (!error) return null
  if (!hasData) return <ErrorPanel message={error} />
  return <RefreshFailedNotice message={error} />
}
