import {
  CircleAlert,
  Clock,
  CloudOff,
  FileWarning,
  GitPullRequestClosed,
  KeyRound,
  PowerOff,
  RefreshCw,
  SearchX,
  Settings2,
} from 'lucide-react'
import type { ReactNode } from 'react'

import { Button } from '@/renderer/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/renderer/components/ui/empty'

import { pullRequestFailure, type PullRequestFailureCode, pullRequestFailureCode } from './pull-request-presentation.js'
import { useOpenSourceControlSettings } from './use-pull-requests.js'

const ICONS: Record<PullRequestFailureCode, ReactNode> = {
  unauthenticated: <KeyRound />,
  unsupported: <GitPullRequestClosed />,
  disabled: <PowerOff />,
  unavailable: <CloudOff />,
  'not-found': <SearchX />,
  timeout: <Clock />,
  conflict: <RefreshCw />,
  'output-limit': <FileWarning />,
  'invalid-request': <CircleAlert />,
  failed: <CircleAlert />,
}

/** A read that failed and left the tab with nothing to show: what went wrong and the ways out. */
export function PullRequestFailure(props: {
  readonly message: string
  /** The forge's wording for the subject, e.g. "pull request". */
  readonly subject: string
  readonly onRetry: () => void
  /** An extra way out, such as going back to the list. */
  readonly action?: ReactNode
}): React.JSX.Element {
  const openSettings = useOpenSourceControlSettings()
  const failure = pullRequestFailure(props.message, props.subject)
  const code = pullRequestFailureCode(props.message) ?? 'failed'
  return (
    <Empty role="alert" className="min-h-48">
      <EmptyHeader>
        <EmptyMedia variant="icon">{ICONS[code]}</EmptyMedia>
        <EmptyTitle>{failure.title}</EmptyTitle>
        <EmptyDescription>{failure.description}</EmptyDescription>
      </EmptyHeader>
      {(failure.settings || failure.retry || props.action !== undefined) && (
        <EmptyContent className="flex-row flex-wrap justify-center gap-2">
          {failure.settings && (
            <Button type="button" size="xs" onClick={openSettings}>
              <Settings2 /> Open Source control settings
            </Button>
          )}
          {failure.retry && (
            <Button type="button" size="xs" variant="outline" onClick={props.onRetry}>
              <RefreshCw /> Try again
            </Button>
          )}
          {props.action}
        </EmptyContent>
      )}
    </Empty>
  )
}
