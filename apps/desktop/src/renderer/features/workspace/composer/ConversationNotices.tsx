import type { QueuedFollowUp } from '@watchtower/shared/schemas/workspace-store'

import { Button } from '@/renderer/components/ui/button'
import { TextTooltip } from '@/renderer/components/ui/tooltip'

import { PromptMessageContent } from '../prompt/PromptMessageContent.js'
import type { currentConversationRuns } from './composer-state.js'

interface QueuedPrompt {
  readonly item: QueuedFollowUp
  readonly number: number
}
type AgentGoal = NonNullable<ReturnType<typeof currentConversationRuns>[number]['goal']>

/** The Conversation's queued follow-ups: each can be cancelled, and a paused queue head resumed. */
export function QueuedPromptList({
  prompts,
  pausedHead,
  cancelDisabled,
  canResume,
  onCancel,
  onResume,
}: {
  readonly prompts: readonly QueuedPrompt[]
  readonly pausedHead: QueuedFollowUp | null | undefined
  readonly cancelDisabled: boolean
  readonly canResume: (item: QueuedFollowUp) => boolean
  readonly onCancel: (commandId: string) => void
  readonly onResume: (item: QueuedFollowUp) => void
}): React.JSX.Element | null {
  if (prompts.length === 0) return null
  return (
    <ol
      data-slot="composer-queued-prompts"
      className="mb-3 max-h-36 space-y-2 overflow-auto"
      aria-label="Queued prompts"
    >
      {prompts.map(({ item, number }) => (
        <li key={item.commandId} className="flex items-start justify-between gap-3 rounded-md border px-3 py-2 text-sm">
          <div className="min-w-0">
            <p className="text-muted-foreground text-xs">
              Queued #{number} · {item.held ? 'Paused' : 'Sends when the agent is available'}
            </p>
            <PromptMessageContent content={item.prompt} attachments={item.attachments} bodyClassName="" />
          </div>
          <div className="flex shrink-0 gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={cancelDisabled}
              onClick={() => onCancel(item.commandId)}
            >
              Cancel
            </Button>
            {item === pausedHead && (
              <Button type="button" size="sm" disabled={!canResume(item)} onClick={() => onResume(item)}>
                Resume
              </Button>
            )}
          </div>
        </li>
      ))}
    </ol>
  )
}

/** The goal the agent pursues in this Conversation and what it has spent on it. */
export function AgentGoalNotice({ goal }: { readonly goal: AgentGoal }): React.JSX.Element {
  return (
    <section
      data-slot="composer-agent-goal"
      className="mb-2 rounded-md border px-3 py-2 text-xs"
      aria-label="Agent goal"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <strong>Agent goal · {goal.status}</strong>
        <span>{goal.tokensUsed.toLocaleString()} tokens used</span>
        {goal.tokenBudget != null && <span>Budget {goal.tokenBudget.toLocaleString()}</span>}
        <span>{goal.timeUsedSeconds.toLocaleString()} seconds</span>
      </div>
      <TextTooltip
        label={goal.objective}
        trigger={<p className="text-muted-foreground mt-1 line-clamp-2">{goal.objective}</p>}
      />
    </section>
  )
}

/** The next message starts a fresh agent session (or hands off to another agent); the button keeps the current one. */
export function FreshSessionNotice({
  message,
  handoff,
  onKeep,
}: {
  readonly message: string
  readonly handoff: boolean
  readonly onKeep: () => void
}): React.JSX.Element {
  return (
    <div
      data-slot="composer-fresh-session"
      className="mb-2 flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm"
      role="status"
    >
      <span>{message}</span>
      <Button type="button" size="sm" variant="outline" onClick={onKeep}>
        {handoff ? 'Keep current agent' : 'Keep current session'}
      </Button>
    </div>
  )
}
