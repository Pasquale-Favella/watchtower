import type { DirectorOverview } from '@watchtower/shared/schemas/director'
import { Play, Settings, SquarePen } from 'lucide-react'

import { DamagedDatabasePanel } from '@/renderer/components/blocks/DamagedDatabasePanel'
import { RemoteBoundary } from '@/renderer/components/blocks/RemoteBoundary'
import { Button } from '@/renderer/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/renderer/components/ui/empty'
import { SidebarTrigger } from '@/renderer/components/ui/sidebar'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/renderer/components/ui/tabs'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { useWorkspaceDamage, useWorkspaceHotkeys } from '@/renderer/features/workspace/public'
import { WorkspaceProjectDialog } from '@/renderer/features/workspace/public-ui'
import { remoteData } from '@/renderer/platform/lib/remote'

import { ActivityTab } from './ActivityTab.js'
import { nextCheckText } from './check-status.js'
import {
  type DirectorTab,
  useCheckNow,
  useDirectorChat,
  useDirectorOverview,
  useDirectorTab,
  useOpenDirectorSettings,
} from './director-hooks.js'
import { DirectorChatTab } from './DirectorChatTab.js'
import { DirectorMascot } from './DirectorMascot.js'
import { DirectorModeControl } from './DirectorModeControl.js'
import { LessonsTab } from './LessonsTab.js'
import { approvalRecord } from './proposal-view.js'
import { ProposalCard } from './ProposalCard.js'

const COLUMN = 'mx-auto w-full max-w-[780px] px-6'

export function DirectorView() {
  useWorkspaceHotkeys()
  const overview = useDirectorOverview()
  const damaged = useWorkspaceDamage()
  const { check, checking } = useCheckNow()
  const openSettings = useOpenDirectorSettings()
  const data = remoteData(overview)
  const nextCheckAt = data?.nextCheckAt ?? null
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" aria-label="Director">
      <WorkspaceProjectDialog />
      <header className="titlebar-row flex items-center gap-2 border-b">
        <SidebarTrigger aria-label="Toggle workspace navigation" />
        <DirectorMascot mood="idle" className="size-4 shrink-0" />
        <h1 className="truncate text-sm font-medium">Director</h1>
        {data && <DirectorModeControl mode={data.settings.mode} />}
        {nextCheckAt !== null && (
          <span className="text-muted-foreground hidden truncate text-xs tabular-nums md:inline">
            {nextCheckText(nextCheckAt)}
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
            current.settings.agent && current.settings.projectIds.length > 0 ? (
              <DirectorTabs overview={current} />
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

function DirectorTabs({ overview }: { readonly overview: DirectorOverview }) {
  const [tab, setTab] = useDirectorTab()
  const { startNew, opening } = useDirectorChat()
  const record = approvalRecord(overview.recent)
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
            <Count value={overview.lessons.length} />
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
      <TabsContent value="chat" className="flex min-h-0 flex-1 flex-col">
        <DirectorChatTab overview={overview} />
      </TabsContent>
      <TabsContent value="review" className="min-h-0 flex-1 overflow-y-auto">
        <div className={`${COLUMN} flex flex-col gap-4 py-5`}>
          {overview.waiting.map(proposal => (
            <ProposalCard key={proposal.id} proposal={proposal} />
          ))}
          {overview.waiting.length === 0 && (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>Nothing to review</EmptyTitle>
                <EmptyDescription>Replies Director drafts for your stopped chats wait here for you.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
          {record && <p className="text-muted-foreground text-center text-xs">{record}</p>}
        </div>
      </TabsContent>
      <TabsContent value="activity" className="min-h-0 flex-1 overflow-y-auto">
        <div className={`${COLUMN} py-5`}>
          <ActivityTab overview={overview} />
        </div>
      </TabsContent>
      <TabsContent value="lessons" className="min-h-0 flex-1 overflow-y-auto">
        <div className={`${COLUMN} py-5`}>
          <LessonsTab lessons={overview.lessons} />
        </div>
      </TabsContent>
    </Tabs>
  )
}
