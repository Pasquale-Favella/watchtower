import { timingInWords, upcomingTimes } from '@watchtower/shared/schedule-words'
import type { AutomationView } from '@watchtower/shared/schemas/automation'
import type { AgentRunId } from '@watchtower/shared/schemas/workspace'
import { CalendarClock, Pause, Pencil, Play } from 'lucide-react'
import { useState } from 'react'

import { Badge } from '@/renderer/components/ui/badge'
import { Button } from '@/renderer/components/ui/button'
import { accessModeConfig } from '@/renderer/features/workspace/public'
import { ProjectLabel } from '@/renderer/features/workspace/public-ui'
import { useTick } from '@/renderer/platform/hooks/use-tick'
import { remoteData } from '@/renderer/platform/lib/remote'

import { nearTimes, nextRunText } from './automation-status.js'
import { AutomationEditorDialog } from './AutomationEditorDialog.js'
import { useAutomationActions, useAutomations } from './automations-hooks.js'

const RUNS_SHOWN = 3

/** The automations Director wrote or changed in one turn, as they are now. */
export function AutomationTurnCards({ runId }: { readonly runId: AgentRunId }) {
  const automations = remoteData(useAutomations())?.filter(automation => automation.directorRunId === runId) ?? []
  return automations.map(automation => <AutomationCard key={automation.id} automation={automation} />)
}

function nextRuns(automation: AutomationView, now: number): string {
  const { nextDueAt, timing } = automation
  if (nextDueAt === null || timing._tag === 'once') return nextRunText(automation, now)
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const starts = [nextDueAt, ...upcomingTimes(timing, { now: nextDueAt, timeZone }, RUNS_SHOWN - 1)]
  return `Next runs: ${nearTimes(starts, now)}`
}

function AutomationCard({ automation }: { readonly automation: AutomationView }) {
  const { setEnabled, runNow, starting } = useAutomationActions()
  const now = useTick(30_000)
  const [editing, setEditing] = useState(false)
  const { id, name, enabled, projectId, timing, lastRun, accessMode } = automation
  const done = timing._tag === 'once' && timing.at <= now
  return (
    <article aria-label={`Automation ${name}`} className="bg-card flex flex-col gap-2 rounded-lg border px-3.5 py-3">
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <CalendarClock aria-hidden className="text-primary size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate font-medium" title={name}>
          {name}
        </span>
        <ProjectLabel projectId={projectId} />
      </div>
      <div className="flex flex-col gap-0.5 text-sm">
        <p className="flex flex-wrap items-center gap-2">
          {timingInWords(timing)}
          {timing._tag === 'cron' && (
            <Badge variant="outline" className="text-muted-foreground font-mono font-normal">
              {timing.expression}
            </Badge>
          )}
        </p>
        <p className="text-muted-foreground text-xs tabular-nums">{nextRuns(automation, now)}</p>
        <p className="text-muted-foreground text-xs">
          {accessModeConfig[accessMode].label}: {accessModeConfig[accessMode].description}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="xs"
          disabled={starting || lastRun?.status === 'queued'}
          onClick={() => void runNow(id)}
        >
          <Play />
          Run now
        </Button>
        {!done && (
          <Button variant="outline" size="xs" onClick={() => void setEnabled(id, !enabled)}>
            {enabled ? <Pause /> : <Play />}
            {enabled ? 'Pause' : 'Resume'}
          </Button>
        )}
        <Button variant="ghost" size="xs" onClick={() => setEditing(true)}>
          <Pencil />
          Edit
        </Button>
      </div>
      <AutomationEditorDialog open={editing} automation={automation} onClose={() => setEditing(false)} />
    </article>
  )
}
