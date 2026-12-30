import type { DirectorOverview, DirectorSettings } from '@watchtower/shared/schemas/director'
import { Play, Settings, SquarePen } from 'lucide-react'

import { DamagedDatabasePanel } from '@/renderer/components/blocks/DamagedDatabasePanel'
import { RemoteBoundary, RemoteNotice } from '@/renderer/components/blocks/RemoteBoundary'
import { Button } from '@/renderer/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/renderer/components/ui/empty'
import { SidebarTrigger } from '@/renderer/components/ui/sidebar'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/renderer/components/ui/tabs'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { useWorkspaceDamage, useWorkspaceHotkeys } from '@/renderer/features/workspace/public'
import { WorkspaceProjectDialog } from '@/renderer/features/workspace/public-ui'
import { useTick } from '@/renderer/platform/hooks/use-tick'
import { remoteData } from '@/renderer/platform/lib/remote'

import { ActivityTab } from './ActivityTab.js'
import { nextCheckText } from './check-status.js'
import {
  type DirectorTab,
  useCheckNow,
  useDirectorLearning,
  useDirectorOverview,
  useDirectorTab,
  useNewDirectorChat,
  useOpenDirectorSettings,
} from './director-hooks.js'
import { DirectorChatTab } from './DirectorChatTab.js'
import { DirectorMascot } from './DirectorMascot.js'
import { DirectorModeControl } from './DirectorModeControl.js'
import { LessonsTab } from './LessonsTab.js'
import { ReviewTab } from './ReviewTab.js'

const COLUMN = 'mx-auto w-full max-w-[780px] px-6'

const isReady = (settings: DirectorSettings) => settings.agent !== null && settings.projectIds.length > 0

export function DirectorView() {
  useWorkspaceHotkeys()
  const overview = useDirectorOverview()
  const damaged = useWorkspaceDamage()
  const { check, checking } = useCheckNow()
  const openSettings = useOpenDirectorSettings()
  const data = remoteData(overview)
  const now = useTick(60_000)
  const nextCheckAt = data?.nextCheckAt ?? null
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" aria-label="Director">
      <WorkspaceProjectDialog />
      <header className="titlebar-row flex items-center gap-2 border-b">
        <SidebarTrigger aria-label="Toggle workspace navigation" />
        <DirectorMascot mood={data && data.waiting.length > 0 ? 'approval' : 'idle'} className="size-4 shrink-0" />
        <h1 className="truncate text-sm font-medium">Director</h1>
        {data && <DirectorModeControl mode={data.settings.mode} />}
        {nextCheckAt !== null && (
          <span className="text-muted-foreground hidden truncate text-xs tabular-nums md:inline">
            {nextCheckText(nextCheckAt, now)}
          </span>
        )}
        <Button variant="outline" size="sm" className="ml-auto" disabled={checking} onClick={() => void check()}>
          <Play />
          Check now
        </Button>
        <TextTooltip
          label="Director settings"
          trigger={
            <Button variant="ghost" size="icon-sm" aria-label="Director settings" onClick={openSettings}>
              <Settings />
            </Button>
          }
        />
      </header>
      {damaged ? (
        <DamagedDatabasePanel damaged={damaged} className="m-4" />
      ) : (
        <RemoteBoundary remote={overview} loadingLabel="Loading Director…">
          {current =>
            isReady(current.settings) || current.chat || current.recent.length > 0 || current.lessons.length > 0 ? (
              <DirectorTabs overview={current} onOpenSettings={openSettings} />
            ) : (
              <DirectorSetup onOpenSettings={openSettings} />
            )
          }
        </RemoteBoundary>
      )}
    </main>
  )
}

function DirectorSetup({ onOpenSettings }: { readonly onOpenSettings: () => void }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>Let Director keep your chats moving</EmptyTitle>
        <EmptyDescription>
          It reads the chats that stopped, drafts the reply you would give, and starts by asking for your approval.
          Choose an agent and the projects it may read.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button size="sm" onClick={onOpenSettings}>
          Set up Director
        </Button>
      </EmptyContent>
    </Empty>
  )
}

function Count({ value }: { readonly value: number }) {
  if (value === 0) return null
  return <span className="bg-muted rounded-full px-1.5 text-[11px] leading-4.5 tabular-nums">{value}</span>
}

function DirectorTabs({
  overview,
  onOpenSettings,
}: {
  readonly overview: DirectorOverview
  readonly onOpenSettings: () => void
}) {
  const [tab, setTab] = useDirectorTab()
  const learning = useDirectorLearning()
  const suggestions = remoteData(learning)?.suggestions.length ?? 0
  const { startNew, opening } = useNewDirectorChat()
  return (
    <Tabs value={tab} onValueChange={value => setTab(value as DirectorTab)} className="min-h-0 flex-1 gap-0">
      <div className={`${COLUMN} flex items-center border-b py-2`}>
        <TabsList variant="line" aria-label="Director">
          <TabsTrigger value="chat">Chat</TabsTrigger>
          <TabsTrigger value="review">
            Review
            <Count value={overview.waiting.length} />
          </TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
          <TabsTrigger value="lessons">
            Lessons
            {suggestions > 0 ? (
              <span className="bg-primary/15 text-primary rounded-full px-1.5 text-[11px] leading-4.5 tabular-nums">
                {suggestions} new
              </span>
            ) : (
              <Count value={overview.lessons.length} />
            )}
          </TabsTrigger>
        </TabsList>
        {tab === 'chat' && (
          <Button
            variant="ghost"
            size="xs"
            className="text-muted-foreground ml-auto"
            disabled={opening}
            onClick={() => void startNew()}
          >
            <SquarePen />
            New chat
          </Button>
        )}
      </div>
      {!isReady(overview.settings) && (
        <div className={`${COLUMN} text-muted-foreground flex items-center gap-2 py-2 text-xs`}>
          <p>
            Checks are off: choose{' '}
            {overview.settings.agent ? 'the projects Director may read' : 'an agent for Director'}.
          </p>
          <Button variant="outline" size="xs" onClick={onOpenSettings}>
            Open settings
          </Button>
        </div>
      )}
      <TabsContent value="chat" className="flex min-h-0 flex-1 flex-col">
        <DirectorChatTab overview={overview} />
      </TabsContent>
      <TabsContent value="review" className="min-h-0 flex-1 overflow-y-auto">
        <div className={`${COLUMN} flex flex-col gap-4 py-5`}>
          <ReviewTab overview={overview} />
        </div>
      </TabsContent>
      <TabsContent value="activity" className="min-h-0 flex-1 overflow-y-auto">
        <div className={`${COLUMN} py-5`}>
          <ActivityTab overview={overview} />
        </div>
      </TabsContent>
      <TabsContent value="lessons" className="min-h-0 flex-1 overflow-y-auto">
        <div className={`${COLUMN} py-5`}>
          <RemoteNotice remote={learning} />
          <LessonsTab lessons={overview.lessons} learning={remoteData(learning)} />
        </div>
      </TabsContent>
    </Tabs>
  )
}
