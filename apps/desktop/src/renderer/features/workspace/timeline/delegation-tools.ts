import type { ToolBlock } from './work-log.js'

const delegationToolPattern = /^(?:(?:mcp__)?watchtower-orchestrator(?:__|\s*[:/]\s*))?(delegation|chat)_([a-z]+)$/i

/** The verb of an orchestration tool: `start` for delegation_start, `chat-send` for chat_send. */
export function delegationToolVerb(name: string): string | undefined {
  const match = delegationToolPattern.exec(name.trim())
  const verb = match?.[2]?.toLowerCase()
  if (!verb) return undefined
  return match?.[1]?.toLowerCase() === 'chat' ? `chat-${verb}` : verb
}

const checking = {
  running: 'Checking delegated tasks',
  completed: 'Checked delegated tasks',
  failed: "Couldn't check delegated tasks",
}

const sentences: Readonly<Record<string, Record<Exclude<ToolBlock['status'], 'unknown'>, string>>> = {
  start: { running: 'Delegating a task', completed: 'Delegated a task', failed: "Couldn't delegate a task" },
  status: checking,
  list: checking,
  read: {
    running: 'Reading a delegated task',
    completed: 'Read a delegated task',
    failed: "Couldn't read a delegated task",
  },
  send: {
    running: 'Messaging a delegated task',
    completed: 'Messaged a delegated task',
    failed: "Couldn't message a delegated task",
  },
  cancel: {
    running: 'Stopping a delegated task',
    completed: 'Stopped a delegated task',
    failed: "Couldn't stop a delegated task",
  },
  capabilities: {
    running: 'Checking delegation targets',
    completed: 'Checked delegation targets',
    failed: "Couldn't check delegation targets",
  },
  'chat-list': { running: 'Listing chats', completed: 'Listed chats', failed: "Couldn't list chats" },
  'chat-read': { running: 'Reading a chat', completed: 'Read a chat', failed: "Couldn't read a chat" },
  'chat-send': {
    running: 'Messaging another chat',
    completed: 'Messaged another chat',
    failed: "Couldn't message another chat",
  },
  'chat-wait': {
    running: 'Waiting for another chat',
    completed: 'Waited for another chat',
    failed: "Couldn't wait for another chat",
  },
  'chat-open': { running: 'Opening a new chat', completed: 'Opened a new chat', failed: "Couldn't open a new chat" },
  'chat-capabilities': {
    running: 'Checking where a chat can open',
    completed: 'Checked where a chat can open',
    failed: "Couldn't check where a chat can open",
  },
}

export function delegationToolSentence(tool: ToolBlock): string | undefined {
  const verb = delegationToolVerb(tool.name)
  if (!verb || !Object.hasOwn(sentences, verb)) return undefined
  return sentences[verb][tool.status === 'unknown' ? 'running' : tool.status]
}

export function delegationStartId(tool: ToolBlock): string | undefined {
  if (delegationToolVerb(tool.name) !== 'start') return undefined
  return tool.orchestration?.delegationId?.trim() || undefined
}
