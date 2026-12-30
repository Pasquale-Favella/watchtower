import { AUTOMATION_RUN_PREFIX, type AutomationChat, type AutomationView } from '@watchtower/shared/schemas/automation'
import type { ScheduleAction, ScheduleRunId } from '@watchtower/shared/schemas/schedule'
import type { AgentRunId, ConversationId, TaskId } from '@watchtower/shared/schemas/workspace'
import { type WorkspaceSnapshot, WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'

import type { WorkspaceStore } from '../../ports/workspace-store.js'
import { chatActivity } from '../commands/chat-message-service.js'
import { latestSession, resumableSession } from '../commands/chat-session.js'
import type { ExecutionService } from '../commands/execution-service.js'
import { type ScheduleActionResult, skippedAction } from './schedule-runner.js'

const RUN_SCAN = 200

export interface AutomationRunnerOptions {
  readonly store: Pick<
    WorkspaceStore['Service'],
    'listAutomations' | 'getProject' | 'createTask' | 'setTaskArchived' | 'readTaskSnapshot' | 'listNativeAgentSessions'
  >
  readonly execution: Pick<ExecutionService['Service'], 'start'>
}

/** Starts the agent of an automation. Every id comes from the start, so a repeated one finds the first agent. */
export const makeAutomationRunner = ({ store, execution }: AutomationRunnerOptions) => {
  const orMissing = <A>(read: Effect.Effect<A, WorkspaceStoreError>) =>
    read.pipe(Effect.catch(error => (error.code === 'not-found' ? Effect.succeed(null) : Effect.fail(error))))

  const hasRun = (snapshot: WorkspaceSnapshot | null, runId: AgentRunId) =>
    snapshot?.runs.some(run => run.id === runId) ?? false

  const createChat = Effect.fn('AutomationRunner.createChat')(function* (
    automation: AutomationView,
    chat: Pick<AutomationChat, 'taskId' | 'conversationId'>,
    startId: ScheduleRunId,
  ) {
    const createdAt = DateTime.formatIso(yield* DateTime.now)
    yield* store.createTask({
      commandId: `automation-chat:${startId}`,
      task: { id: chat.taskId, projectId: automation.projectId, title: automation.name, description: '', createdAt },
      conversation: { id: chat.conversationId, title: automation.name, createdAt },
    })
  })

  /** A chat the agent never wrote in would only be clutter. */
  const archiveChat = Effect.fn('AutomationRunner.archiveChat')(function* (taskId: TaskId, startId: ScheduleRunId) {
    yield* store
      .setTaskArchived({
        commandId: `automation-chat-archive:${startId}`,
        taskId,
        archived: true,
        updatedAt: DateTime.formatIso(yield* DateTime.now),
      })
      .pipe(Effect.ignore)
  })

  type AutomationAction = Extract<ScheduleAction, { readonly _tag: 'automation.run' }>
  const runIdOf = (startId: ScheduleRunId) => `${AUTOMATION_RUN_PREFIX}${startId}` as AgentRunId
  const newChatOf = (startId: ScheduleRunId) => ({
    taskId: `task-${startId}` as TaskId,
    conversationId: `conv-${startId}` as ConversationId,
  })
  const findAutomation = Effect.fn('AutomationRunner.findAutomation')(function* ({ automationId }: AutomationAction) {
    return (yield* store.listAutomations()).find(item => item.id === automationId)
  })

  const findStarted = Effect.fn('AutomationRunner.findStarted')(function* (
    action: AutomationAction,
    startId: ScheduleRunId,
  ) {
    const lastChat = (yield* findAutomation(action))?.lastChat
    for (const taskId of [newChatOf(startId).taskId, ...(lastChat ? [lastChat.taskId] : [])])
      if (hasRun(yield* orMissing(store.readTaskSnapshot(taskId, RUN_SCAN)), runIdOf(startId))) return runIdOf(startId)
    return null
  })

  const start = Effect.fn('AutomationRunner.start')(function* (
    action: AutomationAction,
    startId: ScheduleRunId,
  ): Effect.fn.Return<ScheduleActionResult, unknown> {
    const runId = runIdOf(startId)
    const started = { status: 'started' as const, reason: null, agentRunId: runId }
    const newChat = newChatOf(startId)
    const automation = yield* findAutomation(action)
    if (!automation) return skippedAction('changed')
    const project = yield* orMissing(store.getProject(automation.projectId))
    if (!project || project.project.archivedAt) return skippedAction('not-set-up')
    // The app can quit between creating the chat and starting its agent.
    const created = yield* orMissing(store.readTaskSnapshot(newChat.taskId, RUN_SCAN))

    const { agent, destination, lastChat } = automation
    const previous = lastChat && (yield* store.readTaskSnapshot(lastChat.taskId, RUN_SCAN))
    if (previous && chatActivity(previous, lastChat.conversationId) !== 'idle') return skippedAction('busy')

    const continued = destination !== 'newChat' && lastChat?.projectId === automation.projectId ? lastChat : null
    if (!continued && !created) yield* createChat(automation, newChat, startId)
    const { taskId, conversationId } = continued ?? newChat
    const session =
      previous && continued && destination === 'sameChat'
        ? resumableSession(yield* latestSession(store, continued, previous.runs), agent.connectionId, previous.runs)
        : undefined

    return yield* execution
      .start({
        commandId: `automation-run:${startId}`,
        issuedAt: DateTime.formatIso(yield* DateTime.now),
        runId,
        taskId,
        conversationId,
        checkoutId: project.mainCheckout.id,
        provisionalAgentSessionId: `automation-session:${startId}`,
        generation: session?.generation ?? 1,
        driverId: agent.driverId,
        connectionId: agent.connectionId,
        prompt: automation.prompt,
        attachments: [],
        modelId: agent.modelId,
        modeId: agent.modeId,
        configValues: agent.configValues,
        accessMode: automation.accessMode,
        nativeSessionId: session?.nativeSessionId ?? null,
        retryOfRunId: null,
      })
      .pipe(
        Effect.as<ScheduleActionResult>(started),
        Effect.catch(error =>
          Effect.gen(function* () {
            if (continued && error instanceof WorkspaceStoreError && error.code === 'admission-conflict')
              return skippedAction('busy')
            // A recorded run that could not launch is in the chat, where it says why.
            if (hasRun(yield* orMissing(store.readTaskSnapshot(taskId, RUN_SCAN)), runId)) return started
            if (!continued) yield* archiveChat(taskId, startId)
            return yield* Effect.fail(error)
          }),
        ),
      )
  })

  return { findStarted, start }
}
