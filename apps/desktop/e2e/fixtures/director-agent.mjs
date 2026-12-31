import { randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { URL } from 'node:url'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const logPath = process.argv[2]
const sessions = new Map()
const send = frame => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`)
const log = value => appendFileSync(logPath, `${JSON.stringify(value)}\n`)

const say = (sessionId, text) =>
  send({
    method: 'session/update',
    params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
  })

async function withTools(endpoint, use) {
  const client = new Client({ name: 'watchtower-director-fixture', version: '1' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(endpoint.url), {
      requestInit: { headers: Object.fromEntries(endpoint.headers.map(header => [header.name, header.value])) },
    }),
  )
  try {
    return await use(async (name, args) => {
      const result = await client.callTool({ name, arguments: args })
      const text = result.content[0].text
      log({ kind: 'tool', name, args, isError: result.isError === true, text })
      if (result.isError) throw new Error(`${name}: ${text}`)
      return JSON.parse(text)
    })
  } finally {
    await client.close()
  }
}

const direct = (endpoint, text) =>
  withTools(endpoint, async call => {
    if (text.includes('This is an automatic check')) {
      const chat = /chat id `([^`]+)`/.exec(text)[1]
      const read = await call('director_read', { chat })
      if (!read.messages.some(message => message.text.includes('Shall I update the docs too?')))
        throw new Error('director_read did not return the question')
      const { status } = await call('director_propose', {
        chat,
        outcome: 'message',
        reason: 'The agent asks for a yes on work you already requested.',
        message: 'Yes, update the docs too.',
      })
      return status === 'sent' ? 'I answered one chat for you.' : 'One chat waits for you in Review.'
    }
    if (text.includes('The user pressed Learn from my chats')) {
      const { items } = await call('director_messages', {})
      const saying = words => items.filter(item => item.text.includes(words)).map(item => item.id)
      const lesson = /- `(lesson-[^`]+)`/.exec(text)[1]
      const { waiting } = await call('director_suggest', {
        habits: [
          { text: 'Run the tests and the type check.', messages: saying('type check'), similar: lesson },
          { text: 'Keep each pull request to one change.', messages: saying('one thing'), quote: 'one thing per PR' },
          { text: 'Answer in one short paragraph.', messages: saying('shorter'), project: items[0].project },
          { text: 'Never said.', messages: [1, 2] },
        ],
      })
      return `I found ${waiting} habits.`
    }
    if (text.includes('Always ask for tests')) {
      await call('director_lesson', { text: 'Always ask for tests.', scope: 'everywhere' })
      return 'I will ask for tests from now on.'
    }
    if (text.includes('Every weekday')) {
      const { projects } = await call('director_automations', {})
      await call('director_automation', {
        name: 'Dependency check',
        prompt: 'List the outdated dependencies.',
        project: projects[0],
        schedule: { cron: '0 9-17/2 * * 1-5' },
      })
      return 'Done. It starts at the next time below.'
    }
    const [item] = (await call('director_chats', { all: true })).items
    await call('director_send', { chat: item.chat, message: 'Please add a test.' })
    return `Sent to ${item.link}.`
  })

/** Requests for permission still open, by their frame id. */
const asked = new Map()
const migrate = sessionId =>
  new Promise(resolve => {
    const id = `permission-${randomUUID()}`
    asked.set(id, outcome => resolve(outcome.optionId === 'once' ? 'Migrated.' : 'Left as it was.'))
    send({
      id,
      method: 'session/request_permission',
      params: {
        sessionId,
        toolCall: {
          toolCallId: `tool-${id}`,
          title: 'pnpm db:migrate --env staging',
          kind: 'execute',
          status: 'pending',
          rawInput: { command: 'pnpm db:migrate --env staging' },
        },
        options: [
          { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      },
    })
  })

const work = (sessionId, text) => {
  if (text.includes('Migrate the database')) return migrate(sessionId)
  if (text.includes('Watch the queue')) return new Promise(() => {})
  return reply(text)
}

const reply = text => (text.includes('Fix the parser') ? 'The parser is fixed. Shall I update the docs too?' : 'Done.')

async function answer({ id, params: { sessionId, prompt } }) {
  const text = prompt
    .filter(part => part.type === 'text')
    .map(part => part.text)
    .join('\n')
  const endpoint = sessions.get(sessionId)
  log({ kind: 'prompt', director: endpoint !== undefined, text })
  say(sessionId, endpoint ? await direct(endpoint, text) : await work(sessionId, text))
  send({ id, result: { stopReason: 'end_turn' } })
}

createInterface({ input: process.stdin }).on('line', line => {
  const frame = JSON.parse(line)
  if (asked.has(frame.id)) {
    asked.get(frame.id)(frame.result.outcome)
    asked.delete(frame.id)
  } else if (frame.method === 'initialize') {
    send({
      id: frame.id,
      result: {
        protocolVersion: frame.params.protocolVersion,
        agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
        agentInfo: { name: 'director-fixture', version: '1' },
        authMethods: [],
      },
    })
  } else if (frame.method === 'session/new' || frame.method === 'session/load') {
    const sessionId = frame.params.sessionId ?? `director-${randomUUID()}`
    sessions.set(
      sessionId,
      frame.params.mcpServers.find(server => server.name === 'watchtower-director'),
    )
    send({
      id: frame.id,
      result: {
        sessionId,
        models: {
          currentModelId: 'fixture-model',
          availableModels: [{ modelId: 'fixture-model', name: 'Fixture model' }],
        },
      },
    })
  } else if (frame.method === 'session/prompt') {
    answer(frame).catch(error => {
      log({ kind: 'error', message: error.message })
      send({ id: frame.id, error: { code: -32603, message: error.message } })
    })
  } else if (frame.method === 'session/set_mode' || frame.method === 'session/set_model') {
    send({ id: frame.id, result: {} })
  } else if (frame.id !== undefined && frame.method) {
    send({ id: frame.id, error: { code: -32601, message: 'Unsupported fixture method' } })
  }
})
