import type { WorkspacePullRequestSummary } from '@watchtower/shared/schemas/workspace-pull-requests'

import { Button } from '@/renderer/components/ui/button'
import { pullRequestStateLabel } from '@/renderer/features/pull-requests/lib'
import type { Remote } from '@/renderer/platform/lib/remote'

type PullRequestStatusProps = {
  /** Null until the user asks for the status. */
  readonly remote: Remote<WorkspacePullRequestSummary> | null
  readonly onCheck: () => void
}

/** Contacts no forge before the user presses the button (ADR 0050). */
export function PullRequestStatus({ remote, onCheck }: PullRequestStatusProps): React.JSX.Element {
  const checking = remote !== null && (remote._tag === 'Loading' || (remote._tag === 'Ready' && remote.refreshing))
  const error = remote?._tag === 'Failed' ? remote.error : remote?._tag === 'Ready' ? remote.staleError : null
  return (
    <div
      role="group"
      aria-label="Forge status"
      className="border-border flex items-center gap-3 border-t py-2 text-[11px]"
    >
      <div className="min-w-0 flex-1">
        {remote?._tag === 'Ready' && (
          <>
            <p className="text-foreground truncate font-medium" title={remote.data.title}>
              {remote.data.title}
            </p>
            <p className="text-muted-foreground">
              {pullRequestStateLabel(remote.data)} · <span className="text-success">+{remote.data.additions}</span>{' '}
              <span className="text-destructive">-{remote.data.deletions}</span>
            </p>
          </>
        )}
        {remote === null && (
          <p className="text-muted-foreground">Check status asks the forge for this pull request's title and state.</p>
        )}
        {remote?._tag === 'Loading' && <p className="text-muted-foreground">Checking the forge…</p>}
        {error && (
          <p role="alert" className="text-muted-foreground">
            {error.message}
          </p>
        )}
      </div>
      <Button type="button" size="xs" variant="outline" disabled={checking} onClick={onCheck}>
        {remote === null ? 'Check status' : 'Check again'}
      </Button>
    </div>
  )
}
