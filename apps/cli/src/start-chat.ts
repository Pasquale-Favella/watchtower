import { realpath } from 'node:fs/promises'

import { taskTitleFromPrompt } from '@watchtower/shared/lib/task-title'
import { type AgentAccessMode, DEFAULT_AGENT_ACCESS_MODE } from '@watchtower/shared/schemas/execution'
import type { AgentRunId, TaskId, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceConnection } from '@watchtower/shared/schemas/workspace-connections'
import * as Effect from 'effect/Effect'
import * as Path from 'effect/Path'

import { type Chat, isActive, listChats } from './chats.js'
import { newCommandId } from './command-id.js'
import { CliFailure } from './failure.js'
import { WorkspaceClient } from './workspace-client.js'

export interface AgentChoice {
  readonly agent: string | null
  readonly model: string | null
  readonly accessMode: AgentAccessMode | null
}

export type SentMessage =
  | { readonly _tag: 'Started'; readonly chatId: TaskId; readonly runId: AgentRunId; readonly afterSequence: number }
  /** The chat is busy: the message runs after its current turn. */
  | { readonly _tag: 'Queued'; readonly chatId: TaskId }

const agentList = (connections: readonly WorkspaceConnection[]): string =>
  connections.map(connection => connection.label).join(', ')

/** By id, label or harness, as an agent names one when it opens a chat (ADR 0057). */
export function matchConnections(
  connections: readonly WorkspaceConnection[],
  name: string,
): readonly WorkspaceConnection[] {
  const exact = connections.filter(connection => connection.connectionId === name)
  if (exact.length > 0) return exact
  const wanted = name.toLowerCase()
  const labelled = connections.filter(connection => connection.label.toLowerCase() === wanted)
  return labelled.length > 0
    ? labelled
    : connections.filter(connection => connection.harnessKind.toLowerCase() === wanted)
}

/** The named agent; without a name the one used last, or the only one there is. */
const chooseConnection = Effect.fn('StartChat.chooseConnection')(function* (name: string | null) {
  const client = yield* WorkspaceClient
  const { items } = yield* client['workspace:listConnections']({})
  if (items.length === 0)
    return yield* CliFailure.failed('No coding agent was found on this machine. Install one and sign in to it first.')
  if (name !== null) {
    const matches = matchConnections(items, name)
    const [match] = matches
    if (match && matches.length === 1) return match
    return yield* CliFailure.failed(
      matches.length > 1
        ? `"${name}" matches several agents: ${agentList(matches)}.`
        : `No agent is called "${name}". Available: ${agentList(items)}.`,
    )
  }
  const [only] = items
  if (only && items.length === 1) return only
  const lastUsed = (yield* listChats()).find(chat => items.some(item => item.connectionId === chat.connectionId))
  const recent = items.find(item => item.connectionId === lastUsed?.connectionId)
  if (recent) return recent
  return yield* CliFailure.failed(`Choose an agent with --agent. Available: ${agentList(items)}.`)
})

/** A linked worktree Watchtower did not create would silently run in the main checkout instead. */
const checkoutOf = Effect.fn('StartChat.checkoutOf')(function* (directory: string) {
  const client = yield* WorkspaceClient
  const path = yield* Path.Path
  // The `FileSystem` one keeps short Windows names such as `RUNNER~1`, which the server's paths never have.
  const folder = yield* Effect.tryPromise({
    try: () => realpath(directory),
    catch: () => CliFailure.failed(`The folder ${directory} does not exist.`),
  })
  const registration = yield* client['workspace:registerProject']({
    commandId: yield* newCommandId,
    path: folder,
    name: path.basename(folder) || folder,
  })
  const { mainCheckout, otherCheckouts } = yield* client['workspace:getProject']({
    projectId: registration.project.id,
  })
  const contains = (checkoutPath: string): boolean => {
    const relative = path.relative(checkoutPath, folder)
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
  }
  const checkout = [...otherCheckouts, mainCheckout].find(candidate => contains(candidate.path))
  if (!checkout)
    return yield* CliFailure.failed(`This folder is a worktree Watchtower does not know. Use ${mainCheckout.path}.`)
  return { projectId: registration.project.id, checkoutId: checkout.id }
})

export const startChat = Effect.fn('StartChat.start')(function* (
  prompt: string,
  directory: string,
  choice: AgentChoice,
) {
  const client = yield* WorkspaceClient
  // Before the chat exists, so a refused choice leaves nothing behind.
  const connection = yield* chooseConnection(choice.agent)
  const { projectId, checkoutId } = yield* checkoutOf(directory)
  const { highWatermark } = yield* client['workspace:status']()
  const task = yield* client['workspace:createTask']({
    commandId: yield* newCommandId,
    projectId,
    title: taskTitleFromPrompt(prompt),
    description: '',
  })
  const receipt = yield* client['workspace:startRun']({
    commandId: yield* newCommandId,
    taskId: task.taskId,
    conversationId: task.conversationId,
    checkoutId,
    generation: 1,
    driverId: connection.driverId,
    connectionId: connection.connectionId,
    prompt,
    modelId: choice.model,
    modeId: null,
    accessMode: choice.accessMode ?? DEFAULT_AGENT_ACCESS_MODE,
    nativeSessionId: null,
    retryOfRunId: null,
  })
  return {
    _tag: 'Started',
    chatId: task.taskId,
    runId: receipt.runId,
    afterSequence: highWatermark,
  } satisfies SentMessage
})

const sessionOf = Effect.fnUntraced(function* (chat: Chat, checkoutId: WorkspaceCheckoutId, connectionId: string) {
  const client = yield* WorkspaceClient
  const { items } = yield* client['workspace:listNativeAgentSessions']({ taskId: chat.id })
  return items.findLast(
    session =>
      session.conversationId === chat.conversationId &&
      session.checkoutId === checkoutId &&
      session.connectionId === connectionId &&
      (session.status === 'active' || session.status === 'suspended'),
  )
})

/** Keeps the agent, model and access of the chat's last Run unless told otherwise. */
export const continueChat = Effect.fn('StartChat.continue')(function* (
  chat: Chat,
  prompt: string,
  choice: Omit<AgentChoice, 'agent'>,
) {
  const client = yield* WorkspaceClient
  if (!chat.latest) return yield* CliFailure.failed('This chat never started. Start a new one with "watchtower run".')
  const { run, context } = chat.latest
  const session = yield* sessionOf(chat, context.checkoutId, context.connectionId)
  const message = {
    commandId: yield* newCommandId,
    taskId: chat.id,
    conversationId: chat.conversationId,
    checkoutId: context.checkoutId,
    generation: session?.generation ?? (isActive(run) ? run.generation : 1),
    driverId: context.driverId,
    connectionId: context.connectionId,
    prompt,
    modelId: choice.model ?? context.modelId ?? null,
    modeId: context.modeId ?? null,
    ...(context.configValues ? { configValues: context.configValues } : {}),
    accessMode: choice.accessMode ?? context.accessMode ?? DEFAULT_AGENT_ACCESS_MODE,
    nativeSessionId: session?.nativeSessionId ?? null,
  }
  if (isActive(run)) {
    yield* client['workspace:enqueueFollowUp'](message)
    return { _tag: 'Queued', chatId: chat.id } satisfies SentMessage
  }
  const receipt = yield* client['workspace:startRun']({ ...message, retryOfRunId: null })
  return {
    _tag: 'Started',
    chatId: chat.id,
    runId: receipt.runId,
    afterSequence: chat.highWatermark,
  } satisfies SentMessage
})
