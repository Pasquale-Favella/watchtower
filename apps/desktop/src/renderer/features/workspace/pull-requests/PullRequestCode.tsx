import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import type { WorkspacePullRequestDetail } from '@watchtower/shared/schemas/workspace-pull-requests'
import { useMemo, useState } from 'react'

import { RefreshFailedNotice } from '@/renderer/components/blocks/RemoteBoundary'
import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { LoadingRegion, SkeletonCode } from '@/renderer/components/blocks/skeletons'
import { Button } from '@/renderer/components/ui/button'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { withOccurrenceKeys } from '@/renderer/platform/lib/occurrence-keys'
import { remoteData } from '@/renderer/platform/lib/remote.js'
import { cn } from '@/renderer/platform/lib/utils'

import { InspectionNotice } from '../right-panel/inspection-ui.js'
import { parseUnifiedDiff, splitDiffRows } from '../right-panel/unified-diff.js'
import { forgeWording } from './pull-request-presentation.js'
import { usePullRequestDiff } from './use-pull-requests.js'

interface Props {
  readonly scope: CheckoutScope
  readonly detail: WorkspacePullRequestDetail
  readonly path: string | null
  readonly onPathChange: (path: string) => void
  readonly onReference: (text: string) => void
  readonly onAddReviewComment: (path: string, line: number, side: 'LEFT' | 'RIGHT') => void
}

type SplitRow = ReturnType<typeof splitDiffRows>[number]

function splitRowKey(row: SplitRow): string {
  if (row.kind !== 'lines') return `text:${row.text}`
  return `${row.before?.oldNumber ?? ''}:${row.after?.newNumber ?? ''}`
}

export function PullRequestCode(props: Props): React.JSX.Element {
  const { detail } = props
  const forge = forgeWording(detail.repositoryIdentity.kind)
  const [layout, setLayout] = useState<'unified' | 'split'>('unified')
  const [wrap, setWrap] = useState(false)
  const path = props.path ?? detail.files[0]?.path ?? null
  const diff = usePullRequestDiff(path ? { ...props.scope, number: detail.number, path } : null)
  const diffData = diff && remoteData(diff)
  const parsed = useMemo(() => parseUnifiedDiff(diffData?.patch ?? ''), [diffData])
  const split = useMemo(() => splitDiffRows(parsed), [parsed])
  const [showAll, setShowAll] = useState(false)
  const maxRows = showAll ? Number.MAX_SAFE_INTEGER : 2000
  return (
    <section className="space-y-2" aria-label="Pull request code">
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Pull request file"
          value={path ?? ''}
          onChange={event => {
            props.onPathChange(event.target.value)
            setShowAll(false)
          }}
          className="border-input bg-background h-7 min-w-0 flex-1 rounded-md border px-2 text-xs"
        >
          {detail.files.map(file => (
            <option key={file.path} value={file.path}>
              {file.path} (+{file.additions} -{file.deletions})
            </option>
          ))}
        </select>
        <SegTabs
          aria-label="Diff layout"
          value={layout}
          options={[
            { value: 'unified', label: 'Unified' },
            { value: 'split', label: 'Split' },
          ]}
          onChange={value => setLayout(value === 'split' ? 'split' : 'unified')}
        />
        <Button size="xs" variant="ghost" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
          Wrap
        </Button>
      </div>
      {detail.filesTruncated && (
        <p className="text-muted-foreground text-xs">
          Showing {detail.files.length} of {detail.changedFiles} files returned by {forge.label}.
        </p>
      )}
      {diff?._tag === 'Failed' && <InspectionNotice tone="error">{diff.error.message}</InspectionNotice>}
      {diff?._tag === 'Ready' && diff.staleError && <RefreshFailedNotice message={diff.staleError.message} />}
      {diff?._tag === 'Loading' && (
        <LoadingRegion
          label="Loading pull request diff…"
          className="border-border overflow-hidden rounded-md border p-2.5"
        >
          <SkeletonCode lines={12} />
        </LoadingRegion>
      )}
      {diffData && !diffData.available && (
        <InspectionNotice>
          {forge.label} has no text diff for this file, for example because it is binary or too large.
        </InspectionNotice>
      )}
      {diffData?.available && (
        <div className="border-border overflow-auto rounded-md border" aria-label="Pull request diff">
          <div className={cn('min-w-full font-mono text-[11px] leading-5', !wrap && 'w-max')}>
            {layout === 'unified'
              ? withOccurrenceKeys(parsed.hunks, hunk => hunk.header).map(({ key: hunkKey, item: hunk }) => (
                  <div key={hunkKey}>
                    <div className="bg-muted text-muted-foreground px-2">{hunk.header}</div>
                    {withOccurrenceKeys(
                      hunk.lines.slice(0, maxRows),
                      line => `${line.oldNumber ?? ''}:${line.newNumber ?? ''}`,
                    ).map(({ key, item: line }) => (
                      <div
                        key={key}
                        className={cn(
                          'flex',
                          line.kind === 'addition' && 'bg-success/15',
                          line.kind === 'deletion' && 'bg-destructive/15',
                        )}
                      >
                        <TextTooltip
                          label="Add review comment"
                          trigger={
                            <button
                              type="button"
                              className="text-muted-foreground w-10 shrink-0 px-1 text-right tabular-nums hover:underline"
                              aria-label={`Review old line ${line.oldNumber ?? ''}`}
                              disabled={!line.oldNumber || !path}
                              onClick={() =>
                                path && line.oldNumber && props.onAddReviewComment(path, line.oldNumber, 'LEFT')
                              }
                            >
                              {line.oldNumber ?? ''}
                            </button>
                          }
                        />
                        <TextTooltip
                          label="Add review comment"
                          trigger={
                            <button
                              type="button"
                              className="text-muted-foreground w-10 shrink-0 px-1 text-right tabular-nums hover:underline"
                              aria-label={`Review new line ${line.newNumber ?? ''}`}
                              disabled={!line.newNumber || !path}
                              onClick={() =>
                                path && line.newNumber && props.onAddReviewComment(path, line.newNumber, 'RIGHT')
                              }
                            >
                              {line.newNumber ?? ''}
                            </button>
                          }
                        />
                        <span
                          className={cn(
                            'min-w-0 flex-1 pr-2',
                            wrap ? 'break-all whitespace-pre-wrap' : 'whitespace-pre',
                          )}
                        >
                          {line.kind === 'addition' ? '+' : line.kind === 'deletion' ? '-' : ' '}
                          {line.text}
                        </span>
                      </div>
                    ))}
                  </div>
                ))
              : withOccurrenceKeys(split.slice(0, maxRows), splitRowKey).map(({ key, item: row }) =>
                  row.kind !== 'lines' ? (
                    <div key={key} className="bg-muted text-muted-foreground px-2">
                      {row.text}
                    </div>
                  ) : (
                    <div key={key} className="grid grid-cols-2">
                      {(['before', 'after'] as const).map(side => {
                        const line = row[side]
                        const number = side === 'before' ? line?.oldNumber : line?.newNumber
                        return (
                          <div
                            key={side}
                            className={cn(
                              'flex min-w-0',
                              side === 'before' && 'border-border border-r',
                              line?.kind === 'addition' && 'bg-success/15',
                              line?.kind === 'deletion' && 'bg-destructive/15',
                            )}
                          >
                            <TextTooltip
                              label="Add review comment"
                              trigger={
                                <button
                                  type="button"
                                  className="text-muted-foreground w-10 shrink-0 px-1 text-right tabular-nums hover:underline"
                                  disabled={!number || !path}
                                  onClick={() =>
                                    path &&
                                    number &&
                                    props.onAddReviewComment(path, number, side === 'before' ? 'LEFT' : 'RIGHT')
                                  }
                                >
                                  {number ?? ''}
                                </button>
                              }
                            />
                            <span
                              className={cn(
                                'min-w-0 flex-1 pr-2',
                                wrap ? 'break-all whitespace-pre-wrap' : 'whitespace-pre',
                              )}
                            >
                              {line?.text ?? ''}
                            </span>
                          </div>
                        )
                      })}
                    </div>
                  ),
                )}
          </div>
          {((layout === 'unified' && parsed.hunks.some(hunk => hunk.lines.length > maxRows)) ||
            (layout === 'split' && split.length > maxRows)) && (
            <Button size="xs" variant="ghost" onClick={() => setShowAll(true)}>
              Show all diff lines
            </Button>
          )}
        </div>
      )}
      {diffData?.truncated && (
        <p className="text-muted-foreground text-xs">
          This patch is incomplete. Open the {forge.terminology.singular} on {forge.label} to inspect the remaining
          changes.
        </p>
      )}
      <Button
        size="xs"
        variant="outline"
        disabled={!diffData?.patch}
        onClick={() => {
          const selection = window.getSelection()?.toString().trim()
          props.onReference(`${path ?? ''}\n\n${selection || diffData?.patch || ''}`)
        }}
      >
        Add selection or diff to chat
      </Button>
    </section>
  )
}
