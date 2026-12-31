import { fileURLToPath } from 'node:url'

import { PREFERRED_PORT } from '@watchtower/shared/rpc/web'
import { agentAccessModeSchema } from '@watchtower/shared/schemas/execution'
import type { ChatSummary } from '@watchtower/shared/schemas/machines'
import * as Argument from 'effect/cli/Argument'
import * as Command from 'effect/cli/Command'
import * as Flag from 'effect/cli/Flag'
import * as Config from 'effect/Config'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Path from 'effect/Path'
import * as Stdio from 'effect/Stdio'
import * as Stream from 'effect/Stream'

import { bridge } from './bridge.js'
import { displayId, findChat, isActive, listChats, openChat } from './chats.js'
import { newCommandId } from './command-id.js'
import { desktopDataDirectory, homeDirectory } from './data-directory.js'
import { CliFailure } from './failure.js'
import { follow } from './follow.js'
import { pair } from './pair.js'
import { plainText } from './plain-text.js'
import { answerApproval, requestSummary } from './requests.js'
import { runHistory } from './run-events.js'
import { type OutputFormat, printHint } from './run-output.js'
import { serve } from './serve.js'
import { installService, runService, serviceStatus, uninstallService } from './service.js'
import { continueChat, type SentMessage, startChat } from './start-chat.js'
import { printActivity, printJson, printLine } from './terminal.js'
import { WorkspaceClient, WorkspaceClientLive } from './workspace-client.js'

const watchtower = Command.make('watchtower').pipe(
  Command.withSharedFlags({
    dataDir: Flag.Directory('data-dir').pipe(
      Flag.withDescription("Data folder of the server. The desktop app's folder unless WATCHTOWER_DATA_DIR is set"),
      Flag.withFallbackConfig(Config.String('WATCHTOWER_DATA_DIR')),
      Flag.optional,
    ),
    // Handled before parsing (see `remoteInvocation`); declared for the help and shell completions.
    on: Flag.String('on').pipe(
      Flag.withDescription('Run the command on another machine: a name from your SSH settings, or user@address'),
      Flag.optional,
    ),
  }),
  Command.withDescription('Run coding agents from the terminal, on this machine or another'),
)

const dataDirectory = Effect.gen(function* () {
  const { dataDir } = yield* watchtower
  const path = yield* Path.Path
  return path.resolve(
    yield* Option.match(dataDir, {
      onNone: () => desktopDataDirectory(process.platform),
      onSome: Effect.succeed,
    }),
  )
})

const connected = <A, E, R>(use: Effect.Effect<A, E, R>) =>
  Effect.flatMap(dataDirectory, dataDir => Effect.provide(use, WorkspaceClientLive(dataDir)))

const json = Flag.Boolean('json').pipe(Flag.withDescription('Print JSON, one object per line'), Flag.withDefault(false))
const formatOf = (asJson: boolean): OutputFormat => (asJson ? 'json' : 'text')

const chat = Argument.String('chat').pipe(Argument.withDescription('Chat id, or its first characters'))

const openByReference = (reference: string) => Effect.flatMap(findChat(reference), match => openChat(match.id))

const readStdin = Effect.flatMap(Stdio.Stdio, stdio => Stream.mkString(Stream.decodeText(stdio.stdin)))

const serveCommand = Command.make(
  'serve',
  {
    port: Flag.Int('port').pipe(
      Flag.withDescription(`Loopback port. ${PREFERRED_PORT} by default, or a free one when it is taken`),
      Flag.optional,
    ),
  },
  Effect.fnUntraced(function* ({ port }) {
    yield* serve({ dataDir: yield* dataDirectory, port })
  }),
).pipe(Command.withDescription('Run the Watchtower server on this machine, without the desktop app'))

const serviceCommand = Command.make('service').pipe(
  Command.withDescription('Keep the server running in the background'),
  Command.withSubcommands([
    Command.make(
      'install',
      {},
      Effect.fnUntraced(function* () {
        const { launcher, startsAt } = yield* installService({
          entry: fileURLToPath(import.meta.url),
          dataDir: yield* dataDirectory,
        })
        yield* printLine(`Watchtower is running in the background. ${startsAt}`)
        yield* printActivity(`Command: ${launcher}`)
      }),
    ).pipe(Command.withDescription('Start the server now and whenever this machine starts, or update it')),
    Command.make(
      'uninstall',
      {},
      Effect.fnUntraced(function* () {
        yield* uninstallService()
        yield* printLine('The service is removed. Your chats are still in the data folder.')
      }),
    ).pipe(Command.withDescription('Stop the server and remove the service')),
    Command.make(
      'status',
      {},
      Effect.fnUntraced(function* () {
        const { installed, active, logs } = yield* serviceStatus()
        if (!installed) return yield* printLine('The service is not installed.')
        yield* printLine(active ? 'The service is running.' : `The service is stopped. Details: ${logs}`)
      }),
    ).pipe(Command.withDescription('Show whether the service is installed and running')),
    Command.make('run', {}, () => Effect.flatMap(dataDirectory, runService)).pipe(
      Command.withDescription('Run the server and start it again when it fails. The Windows service runs this'),
    ),
  ]),
)

const statusCommand = Command.make('status', { json }, options =>
  connected(
    Effect.gen(function* () {
      const client = yield* WorkspaceClient
      const { state } = yield* client['workspace:status']()
      const chats = yield* listChats()
      const waiting = chats.filter(item => item.needsYou).length
      const working = chats.filter(item => item.status === 'running' && !item.needsYou).length
      if (options.json) return yield* printJson({ state, chats: chats.length, working, waiting })
      yield* printLine(`Running. ${chats.length} chats, ${working} working, ${waiting} waiting for you.`)
    }),
  ),
).pipe(Command.withDescription('Show whether a server is running and what it is doing'))

const agentsCommand = Command.make('agents', { json }, options =>
  connected(
    Effect.gen(function* () {
      const client = yield* WorkspaceClient
      const { items } = yield* client['workspace:listConnections']({})
      if (options.json)
        return yield* Effect.forEach(
          items,
          ({ connectionId, label, harnessKind }) => printJson({ id: connectionId, label, harness: harnessKind }),
          { discard: true },
        )
      if (items.length === 0) return yield* printLine('No coding agent was found on this machine.')
      yield* Effect.forEach(items, item => printLine(`${item.label}  ${item.harnessKind}`), { discard: true })
    }),
  ),
).pipe(Command.withDescription('List the coding agents this machine can run'))

const pairCommand = Command.make('pair', {}, () =>
  Effect.flatMap(dataDirectory, dataDir => Effect.provide(pair(dataDir), WorkspaceClientLive(dataDir))),
).pipe(Command.withDescription('Connect a phone or a browser to the server on this machine'))

const browsersCommand = Command.make('browsers', { json }, options =>
  connected(
    Effect.gen(function* () {
      const client = yield* WorkspaceClient
      const browsers = yield* client['browsers:list']()
      if (options.json) return yield* Effect.forEach(browsers, printJson, { discard: true })
      if (browsers.length === 0) return yield* printLine('No browser is connected. Add one with "watchtower pair".')
      yield* Effect.forEach(
        browsers,
        item => printLine(plainText(`${displayId(item.id)}  ${item.pairedAt.slice(0, 10)}  ${item.name}`)),
        { discard: true },
      )
    }),
  ),
).pipe(
  Command.withDescription('List the phones and browsers that may use this server'),
  Command.withSubcommands([
    Command.make('remove', { id: Argument.String('id') }, ({ id }) =>
      connected(
        Effect.gen(function* () {
          const client = yield* WorkspaceClient
          const matches = (yield* client['browsers:list']()).filter(item => item.id.startsWith(id))
          const [browser] = matches
          if (!browser || matches.length > 1)
            return yield* CliFailure.failed('No single browser has this id. See "watchtower browsers".')
          yield* client['browsers:remove']({ id: browser.id })
          yield* printLine(plainText(`${browser.name} can no longer use this server.`))
        }),
      ),
    ).pipe(Command.withDescription('Disconnect a phone or browser for good')),
  ]),
)

const bridgeCommand = Command.make('bridge', {}, () => Effect.flatMap(dataDirectory, bridge)).pipe(
  Command.withDescription('Connect another Watchtower to the server on this machine. It starts this over SSH'),
)

const statusLabel = (item: ChatSummary): string => (item.needsYou ? 'needs you' : item.status)

const chatsCommand = Command.make(
  'chats',
  {
    json,
    limit: Flag.Int('limit').pipe(Flag.withDescription('How many chats to show'), Flag.withDefault(20)),
  },
  options =>
    connected(
      Effect.gen(function* () {
        const chats = (yield* listChats()).slice(0, Math.max(0, options.limit))
        if (options.json) return yield* Effect.forEach(chats, printJson, { discard: true })
        if (chats.length === 0) return yield* printLine('No chats yet. Start one with "watchtower run".')
        const statusWidth = Math.max(...chats.map(item => statusLabel(item).length))
        const projectWidth = Math.max(...chats.map(item => item.project.length))
        yield* Effect.forEach(
          chats,
          item =>
            printLine(
              plainText(
                [
                  displayId(item.id),
                  statusLabel(item).padEnd(statusWidth),
                  item.project.padEnd(projectWidth),
                  item.title,
                ].join('  '),
              ),
            ),
          { discard: true },
        )
      }),
    ),
).pipe(Command.withDescription('List chats, the most recent first'))

/** A command sent over SSH starts in the home folder, which is hardly ever the project meant. */
const projectDirectory = Effect.fnUntraced(function* (chosen: Option.Option<string>) {
  if (Option.isSome(chosen)) return chosen.value
  const path = yield* Path.Path
  const home = yield* Config.option(homeDirectory)
  if (Option.isSome(home) && path.resolve('.') === path.resolve(home.value))
    return yield* CliFailure.failed('Choose the project folder with --dir. A relative one starts from the home folder.')
  return '.'
})

const runCommand = Command.make(
  'run',
  {
    message: Argument.String('message').pipe(Argument.withDescription('What the agent should do'), Argument.variadic()),
    stdin: Flag.Boolean('stdin').pipe(
      Flag.withDescription('Add the text piped to this command to the message'),
      Flag.withDefault(false),
    ),
    chat: Flag.String('chat').pipe(
      Flag.withAlias('c'),
      Flag.withDescription('Continue this chat instead of starting one'),
      Flag.optional,
    ),
    continueLast: Flag.Boolean('continue').pipe(
      Flag.withDescription('Continue the most recent chat'),
      Flag.withDefault(false),
    ),
    directory: Flag.Directory('dir').pipe(
      Flag.withDescription('Project folder for a new chat. The current one by default; needed with --on'),
      Flag.optional,
    ),
    agent: Flag.String('agent').pipe(
      Flag.withAlias('a'),
      Flag.withDescription('Agent for a new chat, as "watchtower agents" lists it. The last one used by default'),
      Flag.optional,
    ),
    model: Flag.String('model').pipe(
      Flag.withAlias('m'),
      Flag.withDescription("Model id. The agent's own default, or the chat's"),
      Flag.optional,
    ),
    access: Flag.Literals('access', agentAccessModeSchema.literals).pipe(
      Flag.withDescription('What the agent may do without asking. A new chat asks for approval'),
      Flag.optional,
    ),
    detach: Flag.Boolean('detach').pipe(
      Flag.withAlias('d'),
      Flag.withDescription('Return as soon as the agent has the message'),
      Flag.withDefault(false),
    ),
    json,
  },
  Effect.fnUntraced(function* (options) {
    const piped = options.stdin ? yield* readStdin : ''
    const prompt = [options.message.join(' '), piped]
      .map(part => part.trim())
      .filter(Boolean)
      .join('\n\n')
    if (!prompt) return yield* CliFailure.failed('Write what the agent should do: watchtower run "Fix the login test".')
    const reference = Option.getOrNull(options.chat)
    const continuing = reference !== null || options.continueLast
    if (continuing && Option.isSome(options.agent))
      return yield* CliFailure.failed('A chat keeps its agent. Leave out --agent, or start a new chat.')
    if (continuing && Option.isSome(options.directory))
      return yield* CliFailure.failed('A chat keeps its project. Leave out --dir, or start a new chat.')
    const choice = { model: Option.getOrNull(options.model), accessMode: Option.getOrNull(options.access) }
    const format = formatOf(options.json)
    yield* connected(
      Effect.gen(function* () {
        const send = Effect.gen(function* () {
          if (reference !== null) return yield* continueChat(yield* openByReference(reference), prompt, choice)
          if (!options.continueLast)
            return yield* startChat(prompt, yield* projectDirectory(options.directory), {
              ...choice,
              agent: Option.getOrNull(options.agent),
            })
          const [latest] = yield* listChats()
          if (!latest) return yield* CliFailure.failed('There is no chat to continue.')
          return yield* continueChat(yield* openChat(latest.id), prompt, choice)
        })
        const sent: SentMessage = yield* send
        if (format === 'json') yield* printJson({ chat: sent.chatId, _tag: sent._tag })
        if (sent._tag === 'Queued')
          return yield* printHint(format, sent.chatId, id => `Chat ${id} is working. Your message runs next.`)
        yield* printHint(format, sent.chatId, id => `Chat ${id}`)
        if (!options.detach) yield* follow({ ...sent, format, settled: new Set(), refused: new Set() })
      }),
    )
  }),
).pipe(
  Command.withDescription('Start an agent on a project, or continue a chat, and print its answer'),
  Command.withExamples([
    { command: 'watchtower run "Fix the login test"', description: 'Start a chat in the current folder' },
    { command: 'git diff | watchtower run "Review this" --stdin', description: 'Send piped text with the message' },
    { command: 'watchtower run --continue "Now add a test"', description: 'Continue the most recent chat' },
  ]),
)

const watchCommand = Command.make('watch', { chat, json }, options =>
  connected(
    Effect.gen(function* () {
      const { id, conversationId, latest } = yield* openByReference(options.chat)
      if (!latest) return yield* CliFailure.failed('This chat has not started yet.')
      const history = yield* runHistory(conversationId, latest.run)
      yield* follow({ ...history, chatId: id, runId: latest.run.id, format: formatOf(options.json) })
    }),
  ),
).pipe(Command.withDescription("Show a chat's latest turn, follow it and answer the agent"))

const answerCommand = (name: 'approve' | 'deny', description: string, done: string) =>
  Command.make(name, { chat }, options =>
    connected(
      Effect.gen(function* () {
        const request = yield* answerApproval(yield* openByReference(options.chat), name)
        yield* printLine(plainText(`${done}: ${requestSummary(request)}`))
      }),
    ),
  ).pipe(Command.withDescription(description))

const stopCommand = Command.make('stop', { chat }, options =>
  connected(
    Effect.gen(function* () {
      const { id, latest } = yield* openByReference(options.chat)
      if (!latest || !isActive(latest.run)) return yield* printLine('This chat is not working.')
      const client = yield* WorkspaceClient
      yield* client['workspace:interrupt']({ commandId: yield* newCommandId, runId: latest.run.id })
      yield* printLine(`Stopping chat ${displayId(id)}.`)
    }),
  ),
).pipe(Command.withDescription('Stop the agent of a chat'))

export const cli = watchtower.pipe(
  Command.withSubcommands([
    serveCommand,
    serviceCommand,
    statusCommand,
    agentsCommand,
    runCommand,
    chatsCommand,
    watchCommand,
    answerCommand('approve', 'Allow, once, the action a chat waits for', 'Allowed'),
    answerCommand('deny', 'Refuse the action a chat waits for', 'Denied'),
    stopCommand,
    pairCommand,
    browsersCommand,
    bridgeCommand,
  ]),
)
