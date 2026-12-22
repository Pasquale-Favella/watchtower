import type { PullRequestRow, PullRequestsPayload } from '@watchtower/shared/schemas/pull-requests'
import { ChevronRight, GitPullRequest } from 'lucide-react'
import type { KeyboardEvent, MouseEvent } from 'react'
import { useMemo, useState } from 'react'

import { InfoTip } from '@/renderer/components/blocks/InfoTip'
import { Panel, PanelContent, PanelHeader, PanelTitle } from '@/renderer/components/blocks/Panel'
import { RemoteBoundary } from '@/renderer/components/blocks/RemoteBoundary'
import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { LoadingRegion, SkeletonCard, SkeletonMetricCard, SkeletonRows } from '@/renderer/components/blocks/skeletons'
import { Card } from '@/renderer/components/ui/card'
import { Skeleton } from '@/renderer/components/ui/skeleton'
import { MetricCard } from '@/renderer/features/overview/public'
import { payloadSpan, sessionWord, spanLabel, summarizePullRequests } from '@/renderer/features/pull-requests/lib'
import { PullRequestStatus } from '@/renderer/features/pull-requests/PullRequestStatus'
import { usePullRequestsStore } from '@/renderer/features/pull-requests/use-pull-requests-store'
import { usePullRequestByUrl } from '@/renderer/features/workspace/public'
import { useNativeStore } from '@/renderer/platform/hooks/use-native-store'
import { motionClass } from '@/renderer/platform/lib/motion'
import { providerOptionsFromDetected } from '@/renderer/platform/lib/shell'
import { useCurrencyFormatter } from '@/renderer/platform/lib/use-currency-formatter'
import { cn } from '@/renderer/platform/lib/utils'

function openPr(event: MouseEvent<HTMLAnchorElement>, url: string, open: (url: string) => void): void {
  event.preventDefault()
  event.stopPropagation()
  open(url)
}

// Enter or Space on the inner link must not also toggle the row.
function rowKeyDown(event: KeyboardEvent<HTMLDivElement>, toggle: () => void): void {
  if (event.target !== event.currentTarget) return
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    toggle()
  }
}

type ModelChipsProps = { models: string[]; provenance?: Record<string, string[]> }
function ModelChips({ models, provenance }: ModelChipsProps) {
  const merged = models.flatMap(model => {
    const raws = provenance?.[model]
    return raws?.length ? [{ model, raws }] : []
  })
  return (
    <div className="flex min-w-0 flex-col items-end gap-1">
      <div
        className="flex flex-wrap justify-end gap-1"
        aria-label={models.length ? `Models used: ${models.join(', ')}` : 'No model data'}
      >
        {models.map(model => (
          <span
            key={model}
            className="border-border bg-background text-muted-foreground rounded border px-1.5 py-px font-mono text-[10px]"
          >
            {model}
          </span>
        ))}
      </div>
      {merged.length > 0 && (
        <span
          className="text-muted-foreground block max-w-full truncate text-[10px]"
          title={merged.map(entry => `${entry.model}: ${entry.raws.join(', ')}`).join(' · ')}
        >
          includes {merged.map(entry => entry.raws.join(', ')).join(', ')}
        </span>
      )}
    </div>
  )
}

function PrRowView({ pr, expanded, onToggle }: { pr: PullRequestRow; expanded: boolean; onToggle: () => void }) {
  const { openExternal: open } = useNativeStore()
  const { formatUsd } = useCurrencyFormatter()
  const [statusRequested, setStatusRequested] = useState(false)
  const status = usePullRequestByUrl(statusRequested ? pr.url : null)
  const models = pr.models ?? []
  const categories = pr.categories ?? []
  const catMax = categories.length ? Math.max(...categories.map(cat => cat.cost)) : 0

  return (
    <div className={cn('border-border border-t first:border-t-0', expanded && 'bg-accent/40')}>
      <div
        className="hover:bg-accent flex cursor-pointer items-center gap-3 px-3.5 py-2 transition-colors select-none"
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={onToggle}
        onKeyDown={event => rowKeyDown(event, onToggle)}
      >
        <GitPullRequest className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="min-w-0">
            <a
              className="text-foreground hover:text-primary truncate text-[12.5px] font-medium hover:underline"
              href={pr.url}
              title={pr.url}
              onClick={event => openPr(event, pr.url, open)}
            >
              {pr.label}
            </a>
          </div>
          <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px]">
            <span>{spanLabel(pr.firstStarted, pr.lastEnded)}</span>
            <span>
              {pr.sessions.toLocaleString('en-US')} {sessionWord(pr.sessions)}
            </span>
            <span>{pr.calls.toLocaleString('en-US')} calls</span>
          </div>
        </div>
        <div className="hidden max-w-[260px] min-w-0 shrink-0 flex-col items-end gap-1 lg:flex">
          <span className="text-muted-foreground text-[10px] font-medium tracking-wide uppercase">Models</span>
          <ModelChips models={models} provenance={pr.modelProvenance} />
        </div>
        <div className="w-20 shrink-0 text-right">
          <span className="text-muted-foreground block text-[10px] font-medium tracking-wide uppercase">Spend</span>
          <strong className="text-foreground font-mono text-[12.5px] tabular-nums">{formatUsd(pr.cost)}</strong>
        </div>
        <ChevronRight
          className={cn('text-muted-foreground size-4 shrink-0 transition-transform', expanded && 'rotate-90')}
          aria-hidden="true"
        />
      </div>
      {expanded && (
        <div className="px-3.5 pb-2.5">
          <PullRequestStatus
            remote={status.remote}
            onCheck={statusRequested ? status.refresh : () => setStatusRequested(true)}
          />
          {categories.length > 0 ? (
            <div
              role="region"
              aria-label={`${pr.label} cost breakdown`}
              className="border-border flex flex-col gap-1.5 border-t pt-2"
            >
              <div className="flex items-center justify-between text-[10.5px]">
                <span className="text-muted-foreground font-medium">Work breakdown</span>
                <strong className="text-foreground font-mono tabular-nums">{formatUsd(pr.cost)} total</strong>
              </div>
              <div className="flex flex-col gap-1.5">
                {categories.map(cat => (
                  <div className="flex items-center gap-2.5" key={cat.name}>
                    <span className="text-muted-foreground w-28 shrink-0 truncate text-[11px]">{cat.name}</span>
                    <div className="bg-background h-1.5 flex-1 overflow-hidden rounded-full" aria-hidden="true">
                      <span
                        className="block h-full rounded-full"
                        style={{
                          width: `${catMax > 0 ? (cat.cost / catMax) * 100 : 0}%`,
                          background: 'var(--primary)',
                        }}
                      />
                    </div>
                    <strong className="text-foreground w-16 shrink-0 text-right font-mono text-[11px] tabular-nums">
                      {formatUsd(cat.cost)}
                    </strong>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <p className="border-border text-muted-foreground border-t pt-2 text-[11px]">
              No per-category breakdown for this pull request.
            </p>
          )}
        </div>
      )}
    </div>
  )
}

function HeroMini({ label, info, children }: { label: string; info?: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-1.5">
        <div className="text-muted-foreground truncate text-[10px] font-medium tracking-wide uppercase">{label}</div>
        {info ? <InfoTip label={`About ${label.toLowerCase()}`} text={info} /> : null}
      </div>
      <div className="mt-0.5 min-w-0 text-[12.5px]">{children}</div>
    </div>
  )
}

function SummaryBento({ payload }: { payload: PullRequestsPayload }) {
  const { openExternal: open } = useNativeStore()
  const { formatUsd } = useCurrencyFormatter()
  const { attributedCost } = useMemo(() => summarizePullRequests(payload.rows), [payload])
  const top = payload.rows[0]
  const coveragePct =
    payload.distinctCost > 0
      ? Math.min(100, Math.max(0, Math.round((attributedCost / payload.distinctCost) * 100)))
      : null

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <Card className="border-border bg-card flex flex-col gap-0 rounded-lg border px-4 py-3 shadow-[var(--card-shadow)] ring-0 [--card-spacing:0px] sm:col-span-2">
        <div className="grid flex-1 grid-cols-2 content-between gap-x-4 gap-y-3">
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-1.5">
              <div className="text-muted-foreground truncate text-[11px] font-medium tracking-wider uppercase">
                Attributed spend
              </div>
              <InfoTip
                label="About attributed spend"
                text="AI spend pinned to one of the PRs listed below. Counted turn by turn, so a session working on two PRs splits its cost instead of counting it twice."
              />
            </div>
            <div className="text-primary mt-2 truncate font-mono text-3xl font-semibold tracking-tight tabular-nums">
              {formatUsd(attributedCost)}
            </div>
          </div>
          {coveragePct !== null ? (
            <HeroMini
              label="Coverage"
              info="Share of PR-linked spend pinned to a specific PR. The rest is work from those same sessions done before any PR was mentioned, so it cannot be tied to one PR."
            >
              <span className="block truncate">
                <span className="text-foreground font-mono text-2xl font-semibold tabular-nums">
                  {coveragePct.toLocaleString('en-US')}%
                </span>{' '}
                <span className="text-muted-foreground">of linked spend</span>
              </span>
              <span className="bg-background mt-1.5 block h-1.5 overflow-hidden rounded-full" aria-hidden="true">
                <span
                  className="block h-full rounded-full"
                  style={{ width: `${coveragePct}%`, background: 'var(--primary)' }}
                />
              </span>
            </HeroMini>
          ) : (
            <HeroMini
              label="Coverage"
              info="Share of PR-linked spend pinned to a specific PR. The rest is work from those same sessions done before any PR was mentioned, so it cannot be tied to one PR."
            >
              <span className="block truncate">
                <span className="text-foreground font-mono text-2xl font-semibold tabular-nums">—</span>{' '}
                <span className="text-muted-foreground">of linked spend</span>
              </span>
              <span className="bg-background mt-1.5 block h-1.5 overflow-hidden rounded-full" aria-hidden="true">
                <span className="block h-full rounded-full" style={{ width: '0%', background: 'var(--primary)' }} />
              </span>
            </HeroMini>
          )}
          {top ? (
            <HeroMini
              label="Top PR by spend"
              info="The PR that absorbed the most AI spend in the current scope. Click its name to open it."
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <GitPullRequest className="text-muted-foreground size-3.5 shrink-0" aria-hidden="true" />
                <a
                  className="text-foreground hover:text-primary truncate font-medium hover:underline"
                  href={top.url}
                  title={top.url}
                  onClick={event => openPr(event, top.url, open)}
                >
                  {top.label}
                </a>
                <strong className="text-foreground shrink-0 font-mono tabular-nums">{formatUsd(top.cost)}</strong>
              </span>
            </HeroMini>
          ) : (
            <HeroMini
              label="Top PR by spend"
              info="The PR that absorbed the most AI spend in the current scope. Click its name to open it."
            >
              <span className="text-muted-foreground block truncate">—</span>
            </HeroMini>
          )}
          <HeroMini
            label="Unattributed"
            info="Spend from PR-linked sessions that cannot be tied to one PR - mostly work done before the first PR link appeared in the session."
          >
            <strong className="text-foreground block truncate font-mono tabular-nums">
              {formatUsd(payload.unattributedCost)}
            </strong>
          </HeroMini>
        </div>
      </Card>
      <div className="grid grid-cols-2 gap-3 sm:col-span-1 sm:grid-cols-1">
        <MetricCard
          label="Pull requests"
          value={payload.rows.length.toLocaleString('en-US')}
          sub={payloadSpan(payload.rows)}
          subInline
          info="Distinct PR links found in sessions for the current scope. The line below shows their active window, from the earliest start to the latest end."
        />
        <MetricCard
          label="Linked sessions"
          value={payload.distinctSessions.toLocaleString('en-US')}
          sub={
            payload.rows.length > 0
              ? `Avg ${(payload.distinctSessions / payload.rows.length).toFixed(1)} per PR`
              : undefined
          }
          subInline
          info="Parent sessions that mention at least one PR. Subagent runs are folded into their parent session, so they add cost but never inflate this count."
        />
      </div>
    </div>
  )
}

export function PullRequestsView(): React.JSX.Element {
  const { formatUsd } = useCurrencyFormatter()
  const { pullRequests, provider, setProvider, detectedProviders } = usePullRequestsStore()
  const [expandedUrl, setExpandedUrl] = useState<string | null>(null)

  const providerOptions = providerOptionsFromDetected(detectedProviders)

  return (
    <div className={cn('w-full max-w-[1180px]', motionClass('flex flex-col gap-3', 'section-fade'))}>
      {providerOptions.length > 1 && (
        <div className="flex justify-center">
          <SegTabs aria-label="Provider" options={providerOptions} value={provider} onChange={setProvider} />
        </div>
      )}

      <RemoteBoundary
        remote={pullRequests}
        loading={
          <LoadingRegion label="Loading pull requests…" className="flex flex-col gap-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="border-border bg-card rounded-lg border p-4 sm:col-span-2">
                <div className="grid grid-cols-2 gap-x-4 gap-y-4">
                  <div>
                    <Skeleton className="h-3 w-28" />
                    <Skeleton className="mt-2 h-8 w-32" />
                  </div>
                  <div>
                    <Skeleton className="h-3 w-20" />
                    <Skeleton className="mt-2 h-6 w-24" />
                    <Skeleton className="mt-1.5 h-1.5 w-full rounded-full" />
                  </div>
                  <div>
                    <Skeleton className="h-3 w-24" />
                    <Skeleton className="mt-2 h-6 w-20" />
                  </div>
                  <div>
                    <Skeleton className="h-3 w-24" />
                    <Skeleton className="mt-1 h-3.5 w-full" />
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:col-span-1 sm:grid-cols-1">
                <SkeletonMetricCard />
                <SkeletonMetricCard />
              </div>
            </div>
            <SkeletonCard title>
              <div className="mt-1 pt-2">
                <Skeleton className="h-3.5 w-48" />
              </div>
              <SkeletonRows rows={5} className="mt-1 px-3.5" />
            </SkeletonCard>
          </LoadingRegion>
        }
      >
        {payload =>
          payload.rows.length === 0 ? (
            <Panel>
              <PanelHeader>
                <PanelTitle>Pull request spend</PanelTitle>
              </PanelHeader>
              <PanelContent>
                <p className="text-muted-foreground py-3 text-center text-[11.5px]">
                  PR links are captured as sessions are parsed. Once a session references a pull request, it appears
                  here.
                </p>
              </PanelContent>
            </Panel>
          ) : (
            <>
              <SummaryBento payload={payload} />
              <Panel>
                <PanelHeader>
                  <PanelTitle>Pull request spend</PanelTitle>
                </PanelHeader>
                <PanelContent>
                  <div className="flex items-center justify-between">
                    <div className="text-[11.5px]">
                      <strong className="text-foreground">Attributed pull requests</strong>
                      <span className="text-muted-foreground ml-1.5">Sorted by spend, highest first</span>
                    </div>
                    <span className="text-muted-foreground font-mono text-[11px]">
                      {payload.rows.length.toLocaleString('en-US')} total
                    </span>
                  </div>

                  <div className="mt-1" aria-label="Spend by pull request">
                    {payload.rows.map(pr => (
                      <PrRowView
                        key={pr.url}
                        pr={pr}
                        expanded={expandedUrl === pr.url}
                        onToggle={() => setExpandedUrl(current => (current === pr.url ? null : pr.url))}
                      />
                    ))}
                  </div>

                  <p className="border-border text-muted-foreground mt-2.5 border-t pt-2 text-[10.5px] leading-relaxed">
                    Costs are attributed turn by turn, so every row adds up without double counting.
                    {payload.subagentSessions > 0 &&
                      ` ${payload.subagentSessions.toLocaleString('en-US')} subagent ${payload.subagentSessions === 1 ? 'run is' : 'runs are'} included in the PR where the work happened.`}
                  </p>
                  {payload.unattributedCost > 0 && (
                    <p className="text-muted-foreground mt-1 text-[10.5px]">
                      Not tied to a specific PR: {formatUsd(payload.unattributedCost)}
                    </p>
                  )}
                </PanelContent>
              </Panel>
            </>
          )
        }
      </RemoteBoundary>
    </div>
  )
}
