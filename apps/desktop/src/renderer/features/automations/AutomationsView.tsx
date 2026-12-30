import { timingInWords } from '@watchtower/shared/schedule-words'
import type { AutomationView } from '@watchtower/shared/schemas/automation'
import type { ScheduleId } from '@watchtower/shared/schemas/schedule'
import { CalendarClock, Clock, Plus } from 'lucide-react'
import { useState } from 'react'

import { DamagedDatabasePanel } from '@/renderer/components/blocks/DamagedDatabasePanel'
import { RemoteBoundary } from '@/renderer/components/blocks/RemoteBoundary'
import { Badge } from '@/renderer/components/ui/badge'
import { Button } from '@/renderer/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/renderer/components/ui/empty'
import { SidebarTrigger } from '@/renderer/components/ui/sidebar'
import { useDirectorOverview, useOpenDirector } from '@/renderer/features/director/public'
import { DirectorMascot } from '@/renderer/features/director/public-ui'
import { useWorkspaceDamage, useWorkspaceHotkeys } from '@/renderer/features/workspace/public'
import { WorkspaceProjectDialog } from '@/renderer/features/workspace/public-ui'
import { useTick } from '@/renderer/platform/hooks/use-tick'
import { remoteData } from '@/renderer/platform/lib/remote'

import { nearTime } from './automation-status.js'
import { AutomationEditorDialog } from './AutomationEditorDialog.js'
import { AutomationRow } from './AutomationRow.js'
import { useAutomations } from './automations-hooks.js'

export function AutomationsView() {
  useWorkspaceHotkeys()
  const automations = useAutomations()
  const damaged = useWorkspaceDamage()
  const now = useTick(30_000)
  const [creating, setCreating] = useState(false)
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" aria-label="Automations">
      <WorkspaceProjectDialog />
      <header className="titlebar-row flex items-center gap-2 border-b">
        <SidebarTrigger aria-label="Toggle workspace navigation" />
        <CalendarClock aria-hidden className="text-muted-foreground size-4 shrink-0" />
        <h1 className="truncate text-sm font-medium">Automations</h1>
        <Button size="sm" className="ml-auto" disabled={damaged !== null} onClick={() => setCreating(true)}>
          <Plus />
          New automation
        </Button>
      </header>
      {damaged ? (
        <DamagedDatabasePanel damaged={damaged} className="m-4" />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[860px] flex-col gap-4 px-6 py-5">
            <DirectorCheck now={now} />
            <RemoteBoundary remote={automations} loadingLabel="Loading automations…">
              {items =>
                items.length > 0 ? (
                  <AutomationList automations={items} now={now} />
                ) : (
                  <NoAutomations onCreate={() => setCreating(true)} />
                )
              }
            </RemoteBoundary>
            <p className="text-muted-foreground text-xs">
              Automations run while Watchtower is open, also in the tray. Times use this computer&apos;s time zone.
            </p>
          </div>
        </div>
      )}
      <AutomationEditorDialog open={creating} onClose={() => setCreating(false)} />
    </main>
  )
}

function AutomationList({
  automations,
  now,
}: {
  readonly automations: readonly AutomationView[]
  readonly now: number
}) {
  const [editing, setEditing] = useState<ScheduleId | null>(null)
  return (
    <>
      <ul className="bg-card divide-y rounded-lg border" aria-label="Your automations">
        {automations.map(automation => (
          <AutomationRow
            key={automation.id}
            automation={automation}
            now={now}
            onEdit={() => setEditing(automation.id)}
          />
        ))}
      </ul>
      <AutomationEditorDialog
        open={editing !== null}
        automation={automations.find(automation => automation.id === editing)}
        onClose={() => setEditing(null)}
      />
    </>
  )
}

function NoAutomations({ onCreate }: { readonly onCreate: () => void }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>Put repeated work on a schedule</EmptyTitle>
        <EmptyDescription>
          Write a prompt once, and an agent runs it at the times you choose. You can also ask Director in its chat.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button size="sm" onClick={onCreate}>
          <Plus />
          New automation
        </Button>
      </EmptyContent>
    </Empty>
  )
}

function DirectorCheck({ now }: { readonly now: number }) {
  const director = remoteData(useDirectorOverview())
  const openDirector = useOpenDirector()
  if (!director) return null
  const { nextCheckAt, settings, waiting } = director
  return (
    <section aria-label="Director check" className="bg-card flex items-center gap-3 rounded-lg border px-4 py-3">
      <DirectorMascot mood="idle" className="size-6 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-sm font-medium">
          Director check
          <Badge variant="outline" className="text-muted-foreground font-normal">
            Built in
          </Badge>
        </p>
        <p className="text-muted-foreground flex items-center gap-1.5 text-xs tabular-nums">
          <Clock aria-hidden className="size-3 shrink-0" />
          {nextCheckAt === null
            ? 'Off'
            : `${timingInWords({ _tag: 'interval', minutes: settings.checkEveryMinutes })}, next ${nearTime(nextCheckAt, now)}`}
        </p>
      </div>
      <Button variant="outline" size="sm" onClick={() => openDirector(waiting.length)}>
        Open Director
      </Button>
    </section>
  )
}
