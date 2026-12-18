import type { AgentAccessMode } from '@watchtower/shared/schemas/execution'
import type { ConversationId, TaskId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceConnection } from '@watchtower/shared/schemas/workspace-connections'
import type { SideChatBinding } from '@watchtower/shared/schemas/workspace-side-chats'

import type { WorkspaceRequest } from '../lib.js'
import type { PendingStartStore } from '../pending-start/pending-start-state.js'

/** The agent the parent composer would use, which a side chat's first Run starts with. */
export interface SideChatAgent {
  readonly connection: WorkspaceConnection | null
  /** The connection can open a session and submit to it. */
  readonly canStart: boolean
  readonly modelId: string
  readonly modeId: string
  readonly accessMode: AgentAccessMode
  readonly configValues: Readonly<Record<string, string>>
}

export interface SideChatStartDeps {
  readonly create: (input: {
    readonly parentTaskId: TaskId
    readonly parentConversationId: ConversationId
  }) => Promise<SideChatBinding | null>
  readonly remove: (input: {
    readonly id: SideChatBinding['id']
    readonly parentTaskId: TaskId
    readonly onlyIfUnused: boolean
  }) => Promise<unknown>
  readonly capture: (input: {
    readonly conversationId: ConversationId
    readonly command: WorkspaceRequest<'workspace:startRun'>
    readonly rawDraft: string
  }) => PendingStartStore
  readonly discard: (conversationId: ConversationId, commandId: string) => void
  readonly startRun: (command: WorkspaceRequest<'workspace:startRun'>) => Promise<unknown>
}

/**
 * Opens a side chat of a Conversation and, when `prompt` is not empty, starts its first Run with the parent's agent.
 * Resolves null when no side chat was created. A side chat whose first Run never started is removed again and the
 * error rethrown, so the composer keeps its text.
 */
export async function startSideChat(
  input: {
    readonly parentTaskId: TaskId
    readonly parentConversationId: ConversationId
    readonly prompt: string
    readonly agent: SideChatAgent
  },
  deps: SideChatStartDeps,
): Promise<SideChatBinding | null> {
  const created = await deps.create({
    parentTaskId: input.parentTaskId,
    parentConversationId: input.parentConversationId,
  })
  if (!created) return null
  let capturedCommandId: string | null = null
  try {
    if (input.prompt) {
      const { connection, canStart } = input.agent
      if (!connection || !canStart)
        throw new Error('Connect an agent before starting a side chat. The message is still in the composer.')
      const configValues = input.agent.configValues
      // A side chat shares the parent's checkout, so its first Run uses the binding's checkout.
      const command: WorkspaceRequest<'workspace:startRun'> = {
        commandId: crypto.randomUUID(),
        taskId: created.taskId,
        conversationId: created.conversationId,
        checkoutId: created.checkoutId,
        generation: 1,
        driverId: connection.driverId,
        connectionId: connection.connectionId,
        prompt: input.prompt,
        attachments: [],
        modelId: input.agent.modelId || null,
        modeId: input.agent.modeId || null,
        accessMode: input.agent.accessMode,
        ...(Object.keys(configValues).length > 0 ? { configValues } : {}),
        nativeSessionId: null,
        retryOfRunId: null,
      }
      const saved = deps.capture({ conversationId: created.conversationId, command, rawDraft: input.prompt })
      if (saved.error || saved.records[created.conversationId]?.command.commandId !== command.commandId)
        throw new Error(saved.error ?? 'The side chat message could not be saved.')
      capturedCommandId = command.commandId
      await deps.startRun(command)
    }
    return created
  } catch (cause) {
    if (capturedCommandId) deps.discard(created.conversationId, capturedCommandId)
    await deps.remove({ id: created.id, parentTaskId: input.parentTaskId, onlyIfUnused: true })
    throw cause
  }
}
