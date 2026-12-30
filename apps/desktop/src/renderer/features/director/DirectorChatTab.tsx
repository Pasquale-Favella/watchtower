import type { DirectorOverview } from '@watchtower/shared/schemas/director'
import type { AgentRunId } from '@watchtower/shared/schemas/workspace'
import { Check } from 'lucide-react'

import { ErrorPanel } from '@/renderer/components/blocks/ErrorPanel'
import { LoadingRegion, SkeletonLines } from '@/renderer/components/blocks/skeletons'
import { MascotCharacterContext } from '@/renderer/components/mascot/mascot-character'
import { Button } from '@/renderer/components/ui/button'
import { AutomationTurnCards } from '@/renderer/features/automations/public-ui'
import { AgentScopeContext } from '@/renderer/features/workspace/public'
import { WorkspaceChatColumn } from '@/renderer/features/workspace/public-ui'

import { useDirectorAgentScope, useDirectorChat } from './director-hooks.js'
import { LessonScope } from './LessonScope.js'
import { ProposalCard } from './ProposalCard.js'

export function DirectorChatTab({ overview }: { readonly overview: DirectorOverview }) {
  const { chat, reload } = useDirectorChat()
  const scope = useDirectorAgentScope(overview.settings.agent)
  if (chat._tag === 'Loading')
    return (
      <LoadingRegion label="Opening the chat…" className="max-w-chat mx-auto w-full p-4">
        <SkeletonLines lines={4} />
      </LoadingRegion>
    )
  if (chat._tag === 'Failed')
    return (
      <div className="m-4 space-y-2">
        <ErrorPanel message={chat.error.message} />
        <Button variant="outline" size="sm" onClick={reload}>
          Retry
        </Button>
      </div>
    )
  const { taskId, conversationId } = chat.data
  return (
    <AgentScopeContext value={scope}>
      <MascotCharacterContext value="director">
        <WorkspaceChatColumn
          key={taskId}
          taskId={taskId}
          selectedConversationId={conversationId}
          coach={{
            turnCards: runId => <TurnCards runId={runId} overview={overview} />,
            placeholder: 'Ask Director, or tell it how you want your chats handled',
          }}
        />
      </MascotCharacterContext>
    </AgentScopeContext>
  )
}

function TurnCards({ runId, overview }: { readonly runId: AgentRunId; readonly overview: DirectorOverview }) {
  const proposals = [
    ...new Map([...overview.recent, ...overview.waiting].map(proposal => [proposal.id, proposal])).values(),
  ].filter(proposal => proposal.directorRunId === runId)
  const lessons = overview.lessons.filter(lesson => lesson.directorRunId === runId)
  return (
    <div className="space-y-2 empty:hidden">
      {lessons.map(lesson => (
        <div key={lesson.id} className="bg-card flex items-center gap-2.5 rounded-lg border px-3.5 py-2 text-sm">
          <Check aria-hidden className="text-success size-4 shrink-0" />
          <span className="min-w-0 flex-1 break-words">
            <span className="sr-only">Lesson saved: </span>
            {lesson.text}
          </span>
          <LessonScope scope={lesson.scope} />
        </div>
      ))}
      {proposals.map(proposal => (
        <ProposalCard key={proposal.id} proposal={proposal} />
      ))}
      <AutomationTurnCards runId={runId} />
    </div>
  )
}
