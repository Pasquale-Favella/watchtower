import type { DirectorOverview, DirectorProposalView } from '@watchtower/shared/schemas/director'
import { ArrowUpRight, ChevronRight, Pencil } from 'lucide-react'
import { type ReactNode, useState } from 'react'

import { RemoteNotice } from '@/renderer/components/blocks/RemoteBoundary'
import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { Button } from '@/renderer/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/renderer/components/ui/collapsible'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/renderer/components/ui/empty'
import { ProjectLabel } from '@/renderer/features/workspace/public-ui'
import { useTick } from '@/renderer/platform/hooks/use-tick'
import { clockTime } from '@/renderer/platform/lib/local-time'
import { remoteData } from '@/renderer/platform/lib/remote'
import { cn } from '@/renderer/platform/lib/utils'

import {
  useDirectorProject,
  useDirectorProjectActivity,
  useDirectorSpend,
  useOpenProposalChat,
} from './director-hooks.js'
import { LessonForm } from './LessonForm.js'
import { NothingInProject, ProjectFilter } from './ProjectFilter.js'
import {
  activityDays,
  type ActivityFilter,
  inProject,
  matchesFilter,
  projectChoices,
  proposalLabel,
  type ProposalTone,
  resultText,
  shownMessage,
} from './proposal-view.js'

const FILTERS: ReadonlyArray<{ readonly value: ActivityFilter; readonly label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'sent', label: 'Sent' },
  { value: 'waiting', label: 'Needs you' },
  { value: 'closed', label: 'Nothing sent' },
]

const TONE_CLASS: Record<ProposalTone, string> = {
  sent: 'text-primary',
  waiting: 'text-warning',
  finished: 'text-success',
  quiet: 'text-muted-foreground',
}

export function ActivityTab({ overview }: { readonly overview: DirectorOverview }) {
  const [filter, setFilter] = useState<ActivityFilter>('all')
  const now = useTick(60_000)
  const cost = useDirectorSpend(overview.chatSessionId)
  const spend = remoteData(cost)
  const [project] = useDirectorProject()
  const activity = useDirectorProjectActivity(project)
  // Shows what is already here while the project's own list loads.
  const proposals = project === null ? overview.recent : (remoteData(activity) ?? inProject(overview.recent, project))
  const loaded = project === null || activity._tag === 'Ready'
  const matching = proposals.filter(proposal => matchesFilter(proposal, filter))
  const days = activityDays(matching, now)
  const choices = projectChoices(
    [...overview.recent.map(proposal => proposal.projectId), ...overview.settings.projectIds],
    project,
  )
  return (
    <div className="flex flex-col gap-4">
      <RemoteNotice remote={cost} />
      {project !== null && <RemoteNotice remote={activity} />}
      <div className="flex flex-wrap items-center gap-2">
        <SegTabs
          aria-label="Show activity"
          options={FILTERS}
          value={filter}
          onChange={value => setFilter(value as ActivityFilter)}
        />
        {choices.length > 0 && <ProjectFilter choices={choices} />}
        <p role="status" className="sr-only">
          {project !== null && loaded && `${matching.length} shown`}
        </p>
        {spend && (
          <p className="text-muted-foreground ml-auto text-xs tabular-nums">
            Director’s current session has cost {spend}
          </p>
        )}
      </div>
      {days.map(day => (
        <section key={day.label} aria-label={day.label}>
          <h2 className="text-muted-foreground mb-2 text-xs font-medium">{day.label}</h2>
          <ul className="bg-card divide-y rounded-lg border">
            {day.items.map(proposal => (
              <li key={proposal.id}>
                <ActivityRow proposal={proposal} />
              </li>
            ))}
          </ul>
        </section>
      ))}
      {matching.length === 0 &&
        loaded &&
        (proposals.length > 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>Nothing here</EmptyTitle>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="outline" size="sm" onClick={() => setFilter('all')}>
                Show all activity
              </Button>
            </EmptyContent>
          </Empty>
        ) : project !== null ? (
          <NothingInProject projectId={project} title="No activity">
            Director has not looked at a stopped chat of this project yet.
          </NothingInProject>
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No activity yet</EmptyTitle>
              <EmptyDescription>What Director concludes about each stopped chat is listed here.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ))}
    </div>
  )
}

function ActivityRow({ proposal }: { readonly proposal: DirectorProposalView }) {
  const { text, tone } = proposalLabel(proposal)
  return (
    <Collapsible>
      <CollapsibleTrigger className="group focus-visible:ring-ring/50 flex w-full min-w-0 items-center gap-3 rounded-lg px-4 py-2.5 text-left text-sm outline-none focus-visible:ring-3">
        <time dateTime={proposal.createdAt} className="text-muted-foreground w-16 shrink-0 text-xs tabular-nums">
          {clockTime(new Date(proposal.createdAt))}
        </time>
        <span className={cn('w-28 shrink-0 text-xs font-medium', TONE_CLASS[tone])}>{text}</span>
        <span className="min-w-0 flex-1 truncate">{proposal.chatTitle}</span>
        <ProjectLabel projectId={proposal.projectId} />
        <ChevronRight className="text-muted-foreground size-4 shrink-0 transition-transform group-data-panel-open:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ActivityDetail proposal={proposal} />
      </CollapsibleContent>
    </Collapsible>
  )
}

function Detail({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <dt className="text-muted-foreground w-28 shrink-0 text-xs leading-5">{label}</dt>
      <dd className="min-w-0 flex-1 break-words whitespace-pre-wrap">{children}</dd>
    </div>
  )
}

function ActivityDetail({ proposal }: { readonly proposal: DirectorProposalView }) {
  const openChat = useOpenProposalChat()
  const [correcting, setCorrecting] = useState(false)
  const message = shownMessage(proposal)
  const result = resultText(proposal)
  return (
    <div className="flex flex-col gap-3 px-4 pb-3 text-sm sm:pl-23">
      <dl className="flex flex-col gap-2">
        <Detail label="Why">{proposal.reason}</Detail>
        {message !== null && <Detail label="Message">{message}</Detail>}
        {proposal.lesson && <Detail label="Lesson">{proposal.lesson}</Detail>}
        {result && <Detail label="Result">{result}</Detail>}
      </dl>
      {correcting ? (
        <LessonForm initialScope={{ _tag: 'chat', taskId: proposal.taskId }} onClose={() => setCorrecting(false)} />
      ) : (
        <div className="flex justify-end gap-1">
          <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setCorrecting(true)}>
            <Pencil />
            Teach a lesson
          </Button>
          <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => openChat(proposal)}>
            Open chat
            <ArrowUpRight />
          </Button>
        </div>
      )}
    </div>
  )
}
