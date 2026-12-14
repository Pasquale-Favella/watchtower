import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'

import {
  type CanUseTool,
  type Options,
  type PermissionResult,
  type Query,
  query as sdkQuery,
  type SDKMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Redacted from 'effect/Redacted'
import * as Schema from 'effect/Schema'
import * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'

import {
  type AgentAccessReport,
  type AgentCatalogProbe,
  AgentDriver,
  type AgentDriverConnection,
  type AgentDriverConnectOptions,
  type AgentDriverFailure,
  type AgentDriverOperation,
  type AgentDriverSession,
  type AgentSessionContext,
  type AgentTurnInput,
  AuthenticationRequiredError,
  DriverDisconnectedError,
  DriverTimeoutError,
  DriverUnavailableError,
  InvalidDriverStateError,
  isAgentDriverFailure,
  isAuthenticationRequiredError,
  type NativeSessionReference,
  OutcomeUncertainError,
  ProtocolError,
} from '@/core/ports/agent-driver.js'
import { driverFailures, unsupportedOperations } from '@/infrastructure/agent-harnesses/drivers/driver-failure.js'
import { attachmentText } from '@/infrastructure/agent-harnesses/drivers/prompt-content.js'
import {
  makeRunChannel,
  offerRunEvent,
  type RunChannel,
  runChannelEvents,
  type RunChannelLimits,
} from '@/infrastructure/agent-harnesses/drivers/run-channel.js'
import {
  endpointInstructions,
  hasLedgerEndpoint,
  LEDGER_MCP_SERVER,
} from '@/infrastructure/agent-harnesses/ledger-instructions.js'
import {
  isClaudeReadOnlyOrchestratorTool,
  orchestrationAutoApproved,
  ORCHESTRATOR_MCP_SERVER,
} from '@/infrastructure/agent-harnesses/orchestration.js'
import { hasOrchestratorEndpoint } from '@/infrastructure/agent-harnesses/orchestration-instructions.js'
import {
  claudeCatalogEnvironmentConfig,
  discoverClaudePromptCatalog,
  normalizeAgentPromptCatalog,
} from '@/infrastructure/agent-harnesses/prompt-catalog.js'
import { optionalEnvSecret } from '@/infrastructure/config/environment.js'
import { executablePathEnv } from '@/infrastructure/process/executable.js'
import type {
  AgentAccessMode,
  AgentCapabilities,
  AgentDriverEvent,
  AgentPromptCatalog,
  AgentRequestDecision,
} from '@/shared/schemas/execution.js'
import { DEFAULT_AGENT_ACCESS_MODE } from '@/shared/schemas/execution.js'
import type { AgentRunId } from '@/shared/schemas/workspace.js'

import { claudeExtraArgs, harnessSpawnEnvironment } from '../../runtime-settings.js'
import { claudeSignIn } from './account.js'
import { resolveInstalledClaudeExecutable } from './executable.js'
import { type ClaudeEffortLevel, claudeModelChoices, isClaudeEffort } from './models.js'
import {
  askUserQuestionSchema,
  boundedText,
  type ClaudeMessageContext,
  type ClaudeTranslationState,
  encodeToolInput,
  initialClaudeTranslationState,
  makeAskRequest,
  type ParsedAskUserQuestion,
  permissionResultFor,
  questionRequest,
  translateClaudeMessage,
  undeliveredPermissionResult,
} from './translation.js'

const decodeUnknownOptionAskUserQuestion = Schema.decodeUnknownOption(askUserQuestionSchema)

const DRIVER_ID = 'claude-agent-sdk'
const EVENT_CAPACITY = 1024
const MAX_EVENT_TEXT_BYTES = 16_384
const MAX_QUEUED_EVENT_BYTES = 512 * 1024
const CLAUDE_RUN_CHANNEL_LIMITS: RunChannelLimits = {
  maxEvents: EVENT_CAPACITY,
  maxEventBytes: MAX_EVENT_TEXT_BYTES,
  maxBufferedBytes: MAX_QUEUED_EVENT_BYTES,
  countEventsBy: 'queued',
}
const MAX_TRACKED_RUNS = 32
const RECENT_RUN_ID_LIMIT = 128
const CONTROL_TIMEOUT = '30 seconds'
const EXECUTION_ENVIRONMENT_KEYS = [
  'HOME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'SystemRoot',
  'WINDIR',
  'PATHEXT',
  // Where Claude Code keeps its sign-in, so a run uses the user's own login.
  'CLAUDE_CONFIG_DIR',
  'APPDATA',
  'LOCALAPPDATA',
  'XDG_CONFIG_HOME',
] as const

/** The small official SDK surface used by the driver, replaceable in protocol tests. */
export interface ClaudeAgentSdk {
  readonly query: (params: {
    readonly prompt: string | AsyncIterable<SDKUserMessage>
    readonly options?: Options
  }) => Query
}

export interface ClaudeDriverDependencies {
  readonly sdk?: ClaudeAgentSdk | undefined
  readonly apiKey?: (() => string | undefined) | undefined
  readonly makeId?: (() => string) | undefined
  /** Installed Claude Code executable the SDK drives; the SDK's bundled CLI when absent. */
  readonly executablePath?: (() => string | undefined) | undefined
}

/** The official SDK. */
export const defaultClaudeSdk: ClaudeAgentSdk = { query: sdkQuery }

const supported = (detail: string) => ({
  support: 'supported' as const,
  restrictions: [] as string[],
  evidence: [{ source: 'driver' as const, detail }],
})
const unsupported = (detail: string) => ({
  support: 'unsupported' as const,
  restrictions: [detail],
  evidence: [{ source: 'driver' as const, detail }],
})

const capabilities: AgentCapabilities = {
  promptContent: { images: true, files: true },
  openSession: supported('Creates a Claude Agent SDK streaming-input session.'),
  loadSession: supported(
    'Resumes the exact native session ID using the SDK resume option; there is no fresh-session fallback.',
  ),
  submit: supported(
    'Streams user messages into the native session and awaits the SDK echo before reporting acceptance.',
  ),
  interrupt: supported('Uses the SDK streaming query interrupt control request.'),
  steer: unsupported('The SDK has no in-turn steering API; submit is queued for a subsequent turn.'),
  respond: supported('Resolves the exact pending canUseTool callback while it is held by the SDK.'),
  reconcile: unsupported('The SDK query API does not expose a durable event replay cursor.'),
  delegation: supported('Attaches the watchtower-orchestrator endpoint through the SDK mcpServers option.'),
  models: [],
  modes: [],
}

/** Mode ID written before effort levels existed. It selects the SDK default and stays accepted for old intents. */
const LEGACY_DEFAULT_MODE = 'default'
const CATALOG_PROBE_TIMEOUT_MS = 10_000

interface RunQueue {
  readonly channel: RunChannel
  streamClaimed: boolean
  terminal: boolean
  started: boolean
  submitted: boolean
  acceptance?: Deferred.Deferred<NativeAcceptance, AgentDriverFailure>
}

interface NativeAcceptance {
  readonly nativeSessionId: string
  readonly generation: number
}

interface PendingRequest {
  readonly runId: AgentRunId
  readonly generation: number
  /** Fails (with any value) when the request can no longer be answered; the held callback then denies. */
  readonly decision: Deferred.Deferred<AgentRequestDecision, unknown>
}

const driverFailure = driverFailures(DRIVER_ID)
const unsupportedOperation = unsupportedOperations(DRIVER_ID)

/** A given API key is passed alone; without one, the bundled CLI signs in with the user's Claude Code login. */
const claudeProcessEnvironment = (apiKey: string | undefined): Record<string, string | undefined> => {
  const env: Record<string, string | undefined> = apiKey === undefined ? {} : { ANTHROPIC_API_KEY: apiKey }
  const path = executablePathEnv()
  if (path) env.PATH = path
  for (const name of EXECUTION_ENVIRONMENT_KEYS) {
    const value = process.env[name]
    if (value !== undefined) env[name] = value
  }
  return env
}

type ClaudeLaunchOptions = Pick<Options, 'env' | 'extraArgs' | 'pathToClaudeCodeExecutable'>

/** Defers each tool call to the held permission callback, optionally only for tools with the given name. */
const askBeforeTool = (matcher?: string, allowReadOnlyOrchestration = false): NonNullable<Options['hooks']> => ({
  PreToolUse: [
    {
      ...(matcher === undefined ? {} : { matcher }),
      hooks: [
        async input => {
          // Read-only delegation state never changes authority, so it does not need a prompt.
          const toolName = 'tool_name' in input && typeof input.tool_name === 'string' ? input.tool_name : ''
          const allowed = allowReadOnlyOrchestration && isClaudeReadOnlyOrchestratorTool(toolName)
          return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: allowed ? 'allow' : 'ask' } }
        },
      ],
    },
  ],
})

/** Native SDK policy for an access mode. Only approval-required asks before every tool. The other modes keep
 * AskUserQuestion on the held callback so a question is never answered without the user. */
const claudePermissionOptions = (
  accessMode: AgentAccessMode,
): Pick<Options, 'permissionMode' | 'allowDangerouslySkipPermissions' | 'hooks'> => {
  switch (accessMode) {
    case 'approval-required':
      return { permissionMode: 'default', hooks: askBeforeTool(undefined, true) }
    case 'auto-accept-edits':
      return { permissionMode: 'acceptEdits', hooks: askBeforeTool('AskUserQuestion') }
    case 'auto':
      return { permissionMode: 'auto', hooks: askBeforeTool('AskUserQuestion') }
    case 'full-access':
      return {
        permissionMode: 'bypassPermissions',
        allowDangerouslySkipPermissions: true,
        hooks: askBeforeTool('AskUserQuestion'),
      }
  }
}

const CLAUDE_ACCESS_CONFIRMATION_DEADLINE = '10 seconds'

/** The SDK accepts the native permission mode on the live query. A rejected or unanswered change stays unconfirmed. */
const confirmClaudeAccess = (
  query: Query,
  permissionMode: Options['permissionMode'],
): Effect.Effect<AgentAccessReport, never> =>
  Effect.tryPromise({
    try: () => query.setPermissionMode(permissionMode ?? 'default'),
    catch: () => undefined,
  }).pipe(
    Effect.timeout(CLAUDE_ACCESS_CONFIRMATION_DEADLINE),
    Effect.map((): AgentAccessReport => ({ status: 'confirmed' })),
    Effect.catch(() => Effect.succeed<AgentAccessReport>({ status: 'unconfirmed' })),
  )

/** A streaming prompt that sends nothing, so a probe query never starts a turn. It ends when the probe aborts. */
const idlePrompt = (signal: AbortSignal): AsyncIterable<SDKUserMessage> => ({
  [Symbol.asyncIterator]: () => ({
    next: async (): Promise<IteratorResult<SDKUserMessage>> => {
      if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve()))
      return { done: true, value: undefined }
    },
  }),
})

/** Reads the models Claude Code offers, with each model's effort levels, from a query that never sends a turn. */
const probeClaudeCatalog = (
  sdk: ClaudeAgentSdk,
  launch: ClaudeLaunchOptions,
): Effect.Effect<AgentCatalogProbe, AgentDriverFailure> =>
  Effect.acquireUseRelease(
    Effect.try({
      try: () => {
        const abortController = new AbortController()
        const probe = sdk.query({
          prompt: idlePrompt(abortController.signal),
          options: {
            cwd: tmpdir(),
            abortController,
            ...launch,
            settingSources: [],
            permissionMode: 'default',
            canUseTool: async () => ({ behavior: 'deny', message: 'Catalog probes never run tools.' }),
          },
        })
        return { probe, abortController }
      },
      catch: error => driverFailure(DriverUnavailableError, 'probeCatalog', error),
    }),
    ({ probe }) =>
      Effect.all(
        [
          Effect.tryPromise({
            try: () => probe.supportedModels(),
            catch: error => driverFailure(ProtocolError, 'probeCatalog', error),
          }),
          // The account is extra: models still list when the CLI cannot report it.
          Effect.tryPromise({
            try: () => probe.accountInfo(),
            catch: error => driverFailure(ProtocolError, 'probeCatalog', error),
          }).pipe(Effect.option),
        ],
        { concurrency: 'unbounded' },
      ).pipe(
        Effect.timeoutOption(`${CATALOG_PROBE_TIMEOUT_MS} millis`),
        Effect.flatMap(result =>
          result._tag === 'Some'
            ? Effect.succeed(result.value)
            : Effect.fail(driverFailure(DriverTimeoutError, 'probeCatalog')),
        ),
        Effect.map(([models, account]) => ({
          models: claudeModelChoices(models, 240),
          modes: [],
          ...(account._tag === 'Some' ? { signIn: claudeSignIn(account.value) } : {}),
        })),
      ),
    ({ probe, abortController }) =>
      Effect.sync(() => {
        abortController.abort()
        try {
          probe.close()
        } catch {
          /* The probe process is already gone. */
        }
      }),
  )

const probeClaudePromptCommands = (
  sdk: ClaudeAgentSdk,
  workspacePath: string,
  launch: ClaudeLaunchOptions,
): Effect.Effect<AgentPromptCatalog['commands'], AgentDriverFailure> =>
  Effect.acquireUseRelease(
    Effect.try({
      try: () => {
        const abortController = new AbortController()
        const probe = sdk.query({
          prompt: idlePrompt(abortController.signal),
          options: {
            cwd: workspacePath,
            abortController,
            ...launch,
            settingSources: ['user', 'project', 'local'],
            settings: { disableAllHooks: true },
            allowedTools: [],
            mcpServers: {},
            permissionMode: 'default',
            canUseTool: async () => ({ behavior: 'deny', message: 'Prompt catalog probes never run tools.' }),
          },
        })
        return { probe, abortController }
      },
      catch: error => driverFailure(DriverUnavailableError, 'discoverPromptCatalog', error),
    }),
    ({ probe }) =>
      Effect.tryPromise({
        try: () => probe.initializationResult(),
        catch: error => driverFailure(ProtocolError, 'discoverPromptCatalog', error),
      }).pipe(
        Effect.timeoutOption(`${CATALOG_PROBE_TIMEOUT_MS} millis`),
        Effect.flatMap(result =>
          result._tag === 'Some'
            ? Effect.succeed(result.value.commands)
            : Effect.fail(driverFailure(DriverTimeoutError, 'discoverPromptCatalog')),
        ),
        Effect.map(commands => [
          { name: 'compact', description: 'Compact this conversation to free up context.' },
          ...commands.flatMap(command => {
            const name = command.name.trim()
            if (!name) return []
            const description = command.description?.trim() ?? ''
            const inputHint = command.argumentHint?.trim()
            return [{ name, description, ...(inputHint ? { inputHint } : {}) }]
          }),
        ]),
      ),
    ({ probe, abortController }) =>
      Effect.sync(() => {
        abortController.abort()
        try {
          probe.close()
        } catch {
          /* The probe process is already gone. */
        }
      }),
  )

const modeOptions = (
  context: AgentSessionContext,
  native: NativeSessionReference | undefined,
  nativeSessionId: string,
  launch: ClaudeLaunchOptions,
): Options => {
  const instructions = endpointInstructions('claude', context.mcpEndpoints)
  const allowedTools = [
    ...(hasOrchestratorEndpoint(context.mcpEndpoints) &&
    orchestrationAutoApproved(context.accessMode ?? DEFAULT_AGENT_ACCESS_MODE)
      ? [`mcp__${ORCHESTRATOR_MCP_SERVER}`]
      : []),
    ...(hasLedgerEndpoint(context.mcpEndpoints) ? [`mcp__${LEDGER_MCP_SERVER}`] : []),
  ]
  return {
    cwd: context.workspacePath,
    ...(context.modelId !== undefined ? { model: context.modelId } : {}),
    ...(context.modeId !== undefined && isClaudeEffort(context.modeId) ? { effort: context.modeId } : {}),
    ...launch,
    ...claudePermissionOptions(context.accessMode ?? DEFAULT_AGENT_ACCESS_MODE),
    // Outside approval-required the orchestration tools run without a prompt; delegation never widens a child's access.
    // The ledger tools only read, so they run without a prompt in every access mode.
    ...(allowedTools.length > 0 ? { allowedTools } : {}),
    settingSources: ['user', 'project', 'local'],
    tools: { type: 'preset', preset: 'claude_code' },
    ...(instructions === undefined
      ? {}
      : { systemPrompt: { type: 'preset' as const, preset: 'claude_code' as const, append: instructions } }),
    includePartialMessages: true,
    ...(context.mcpEndpoints?.length
      ? {
          mcpServers: Object.fromEntries(
            context.mcpEndpoints.map(endpoint => [
              endpoint.name,
              { type: 'http' as const, url: endpoint.url, headers: { Authorization: `Bearer ${endpoint.token}` } },
            ]),
          ),
        }
      : {}),
    ...(native ? { resume: native.nativeSessionId } : { sessionId: nativeSessionId }),
  }
}

const makeSession = (
  scope: Scope.Scope,
  context: AgentSessionContext,
  native: NativeSessionReference | undefined,
  freshNativeSessionId: string | undefined,
  generation: number,
  sdk: ClaudeAgentSdk,
  id: () => string,
  launch: ClaudeLaunchOptions,
  catalogEfforts?: ReadonlyMap<string, ReadonlySet<ClaudeEffortLevel>>,
): Effect.Effect<AgentDriverSession, AgentDriverFailure> =>
  Effect.gen(function* () {
    const operation: AgentDriverOperation = native ? 'loadSession' : 'openSession'
    const nativeSessionId = native?.nativeSessionId ?? freshNativeSessionId ?? id()
    const apiKey = launch.env?.ANTHROPIC_API_KEY || undefined
    if (context.modeId !== undefined && context.modeId !== LEGACY_DEFAULT_MODE && !isClaudeEffort(context.modeId)) {
      return yield* driverFailure(InvalidDriverStateError, operation)
    }
    const supportedEfforts = context.modelId ? catalogEfforts?.get(context.modelId) : undefined
    if (
      context.modeId !== undefined &&
      context.modeId !== LEGACY_DEFAULT_MODE &&
      supportedEfforts !== undefined &&
      !supportedEfforts.has(context.modeId)
    ) {
      return yield* driverFailure(InvalidDriverStateError, operation)
    }
    const runtimeContext = yield* Effect.context()
    const runPromise = Effect.runPromiseWith(runtimeContext)
    const inputQueue = yield* Queue.bounded<SDKUserMessage>(64)
    const runs = new Map<AgentRunId, RunQueue>()
    const recentRunIds = new Set<AgentRunId>()
    const recentRunOrder: AgentRunId[] = []
    const pending = new Map<string, PendingRequest>()
    const messagesByUuid = new Map<string, AgentRunId>()
    /** The message translator's state; also read by `canUseTool` and written when the SDK pulls a prompt. */
    let translation: ClaudeTranslationState = initialClaudeTranslationState
    const closed = { value: false }
    const pumpFailure = { value: undefined as AgentDriverFailure | undefined }
    const queryOptions = modeOptions(context, native, nativeSessionId, launch)

    const prompt: AsyncIterable<SDKUserMessage> = {
      [Symbol.asyncIterator]() {
        return {
          next: async (): Promise<IteratorResult<SDKUserMessage>> => {
            try {
              const message = await runPromise(Queue.take(inputQueue))
              if (typeof message.uuid === 'string')
                translation = { ...translation, currentRunId: messagesByUuid.get(message.uuid) }
              return { done: false, value: message }
            } catch {
              return { done: true, value: undefined }
            }
          },
        }
      },
    }

    const emit = (runId: AgentRunId | undefined, event: AgentDriverEvent): Effect.Effect<void, AgentDriverFailure> =>
      Effect.gen(function* () {
        if (!runId) return
        const run = runs.get(runId)
        if (!run || run.terminal) return
        const offered = yield* offerRunEvent(run.channel, event)
        if (offered === 'bytes-exceeded') {
          return yield* driverFailure(DriverDisconnectedError, 'events')
        }
        if (offered !== 'offered') {
          return yield* driverFailure(DriverDisconnectedError, 'events')
        }
      })

    const startRun = (
      runId: AgentRunId,
      operation: AgentDriverOperation,
    ): Effect.Effect<RunQueue, AgentDriverFailure> =>
      Effect.gen(function* () {
        const existing = runs.get(runId)
        if (existing) return existing
        if (runs.size >= MAX_TRACKED_RUNS) {
          return yield* driverFailure(InvalidDriverStateError, operation)
        }
        const channel = yield* makeRunChannel(CLAUDE_RUN_CHANNEL_LIMITS)
        const run: RunQueue = {
          channel,
          streamClaimed: false,
          terminal: false,
          started: false,
          submitted: false,
        }
        runs.set(runId, run)
        return run
      })

    /** Holds one `canUseTool` call until the user decides. Runs under the session's captured context; an aborted
     *  SDK signal interrupts it, and an interrupted or failed wait answers with a denial. */
    const answerToolRequest = Effect.fnUntraced(function* (
      toolName: string,
      toolInput: Record<string, unknown>,
      options: Parameters<CanUseTool>[2],
    ): Effect.fn.Return<PermissionResult> {
      const runId = translation.currentRunId
      if (!runId || closed.value || options.signal.aborted) {
        return {
          behavior: 'deny',
          message: 'This run is no longer active. Do not retry this tool unless the user asks.',
        }
      }
      let parsedQuestions: ParsedAskUserQuestion | undefined
      if (toolName === 'AskUserQuestion') {
        const decoded = decodeUnknownOptionAskUserQuestion(toolInput)
        if (decoded._tag === 'None')
          return { behavior: 'deny', message: 'The question request was malformed and was not shown to the user.' }
        parsedQuestions = decoded.value
      }
      const requestId = id()
      const decision = Deferred.makeUnsafe<AgentRequestDecision, unknown>()
      pending.set(requestId, { runId, generation, decision })
      const title = boundedText(
        options.title ??
          `${toolName} requires your approval.\n${encodeToolInput(toolInput) ?? '[Tool input could not be rendered]'}`,
      )
      const event = parsedQuestions
        ? questionRequest(
            parsedQuestions,
            requestId,
            runId,
            context.sessionId,
            generation,
            options.requestId,
            options.toolUseID,
            toolInput,
          )
        : makeAskRequest(
            toolName,
            title,
            requestId,
            runId,
            context.sessionId,
            generation,
            options.requestId,
            options.toolUseID,
            toolInput,
            options.suppressAlwaysAllowRule !== true,
          )
      return yield* Effect.gen(function* () {
        yield* emit(runId, { kind: 'requestPending', request: event })
        const answer = yield* Deferred.await(decision)
        yield* emit(runId, { kind: 'requestResolved', requestId, decision: answer })
        return permissionResultFor(
          {
            toolName,
            toolInput,
            toolUseID: options.toolUseID,
            ...(options.suggestions?.length ? { suggestions: options.suggestions } : {}),
            ...(parsedQuestions ? { questions: parsedQuestions } : {}),
          },
          answer,
        )
      }).pipe(
        Effect.catch(() => Effect.succeed(undeliveredPermissionResult)),
        Effect.ensuring(Effect.sync(() => pending.delete(requestId))),
      )
    })

    const canUseTool: CanUseTool = (toolName, toolInput, options) =>
      runPromise(answerToolRequest(toolName, toolInput, options), { signal: options.signal }).catch(
        () => undeliveredPermissionResult,
      )

    queryOptions.canUseTool = canUseTool

    const query = yield* Effect.try({
      try: () => sdk.query({ prompt, options: queryOptions }),
      catch: error => driverFailure(DriverUnavailableError, operation, error),
    })

    const messageContext: ClaudeMessageContext = {
      nativeSessionId,
      usesOwnApiKey: apiKey !== undefined,
      runForUserMessage: uuid => messagesByUuid.get(uuid),
    }

    /** Settles everything a finished turn leaves open: acceptance, pending requests, the prompt uuid, the channel. */
    const endTurn = (runId: AgentRunId): Effect.Effect<void> =>
      Effect.gen(function* () {
        const run = runs.get(runId)
        if (!run) return
        if (run.acceptance)
          Deferred.doneUnsafe(run.acceptance, Effect.fail(driverFailure(OutcomeUncertainError, 'submit')))
        for (const [uuid, uuidRunId] of messagesByUuid) {
          if (uuidRunId === runId) messagesByUuid.delete(uuid)
        }
        for (const [requestId, request] of pending) {
          if (request.runId === runId) {
            Deferred.doneUnsafe(request.decision, Effect.fail('turn-ended'))
            pending.delete(requestId)
          }
        }
        run.terminal = true
        yield* Queue.end(run.channel.queue)
      })

    /** Applies one SDK message: the translator decides, this function performs. */
    const processMessage = (message: SDKMessage): Effect.Effect<void, AgentDriverFailure> =>
      Effect.gen(function* () {
        const step = translateClaudeMessage(translation, message, messageContext)
        if (step.failure !== undefined)
          return yield* driverFailure(
            step.failure === 'session-mismatch' ? ProtocolError : AuthenticationRequiredError,
            'events',
          )
        // Committed before any event is offered, so a prompt pulled meanwhile updates the newest state.
        translation = step.state
        for (const output of step.outputs) {
          switch (output._tag) {
            case 'Emit':
              yield* emit(output.runId, output.event)
              break
            case 'Accepted': {
              const run = runs.get(output.runId)
              if (run?.acceptance) Deferred.doneUnsafe(run.acceptance, Effect.succeed({ nativeSessionId, generation }))
              messagesByUuid.delete(output.userMessageUuid)
              break
            }
            case 'TurnEnded':
              yield* endTurn(output.runId)
              break
          }
        }
      })

    /** Ends the session after its message stream ended or failed. The query closes first, so nothing waiting on a run
     *  (a submit awaiting acceptance, a held tool request) resumes while the SDK process is still open. */
    const stopSession = (failure: AgentDriverFailure, acceptanceFailure: AgentDriverFailure) =>
      Effect.gen(function* () {
        closed.value = true
        yield* Queue.shutdown(inputQueue)
        query.close()
        for (const request of pending.values()) Deferred.doneUnsafe(request.decision, Effect.fail(failure))
        pending.clear()
        for (const run of runs.values()) {
          if (!run.terminal) {
            if (run.acceptance) Deferred.doneUnsafe(run.acceptance, Effect.fail(acceptanceFailure))
            run.terminal = true
            yield* Queue.fail(run.channel.queue, failure)
          }
        }
        messagesByUuid.clear()
        translation = initialClaudeTranslationState
      })

    const pump = Effect.gen(function* () {
      while (!closed.value) {
        const next = yield* Effect.tryPromise({
          try: () => query.next(),
          catch: error => driverFailure(DriverDisconnectedError, 'events', error),
        })
        if (next.done)
          return yield* stopSession(
            driverFailure(DriverDisconnectedError, 'events'),
            driverFailure(OutcomeUncertainError, 'submit'),
          )
        yield* processMessage(next.value)
      }
    }).pipe(
      Effect.catch(error => {
        const failure = isAgentDriverFailure(error) ? error : driverFailure(DriverDisconnectedError, 'events', error)
        pumpFailure.value = failure
        return stopSession(
          failure,
          isAuthenticationRequiredError(failure) ? failure : driverFailure(OutcomeUncertainError, 'submit'),
        )
      }),
    )

    yield* Scope.provide(scope)(Effect.forkScoped(pump))
    yield* Scope.addFinalizer(
      scope,
      Effect.gen(function* () {
        closed.value = true
        yield* Queue.shutdown(inputQueue)
        for (const request of pending.values()) Deferred.doneUnsafe(request.decision, Effect.fail('session-closed'))
        pending.clear()
        for (const run of runs.values())
          if (run.acceptance)
            Deferred.doneUnsafe(run.acceptance, Effect.fail(driverFailure(OutcomeUncertainError, 'submit')))
        messagesByUuid.clear()
        translation = initialClaudeTranslationState
        for (const runId of runs.keys()) yield* queueFailure(runId)
        query.close()
      }),
    )

    const queueFailure = (runId: AgentRunId): Effect.Effect<void, never> =>
      Effect.gen(function* () {
        const run = runs.get(runId)
        if (run && !run.terminal) {
          run.terminal = true
          yield* Queue.shutdown(run.channel.queue)
        }
      })

    const accessReport = yield* confirmClaudeAccess(query, queryOptions.permissionMode)
    const activeSession = {
      identity: { nativeSessionId, generation },
      capabilities,
      accessReport,
      events: (runId: AgentRunId, afterCursor?: string) => {
        if (afterCursor !== undefined) return Stream.fail(driverFailure(ProtocolError, 'events'))
        if (recentRunIds.has(runId) && !runs.has(runId)) {
          return Stream.fail(driverFailure(InvalidDriverStateError, 'events'))
        }
        return Stream.unwrap(
          startRun(runId, 'events').pipe(
            Effect.flatMap(run => {
              if (run.streamClaimed) {
                return Effect.fail(driverFailure(InvalidDriverStateError, 'events'))
              }
              run.streamClaimed = true
              return Effect.succeed(
                runChannelEvents(run.channel).pipe(
                  Stream.ensuring(
                    Effect.gen(function* () {
                      if (run.terminal || !run.submitted) {
                        runs.delete(runId)
                        if (!run.terminal) yield* Queue.shutdown(run.channel.queue)
                      }
                    }),
                  ),
                ),
              )
            }),
          ),
        )
      },
      submit: (input: AgentTurnInput) =>
        Effect.gen(function* () {
          if (closed.value) return yield* pumpFailure.value ?? driverFailure(DriverDisconnectedError, 'submit')
          const previousActive = [...runs.entries()].some(
            ([activeRunId, run]) => activeRunId !== input.runId && !run.terminal,
          )
          if (previousActive) return yield* driverFailure(InvalidDriverStateError, 'submit')
          if (input.attachmentIds.length > 0) return yield* unsupportedOperation('submit', 'attachment-ids-unsupported')
          if (input.messages.length === 0 || input.messages.some(message => message.role !== 'user')) {
            return yield* driverFailure(InvalidDriverStateError, 'submit')
          }
          const text = input.messages.map(message => message.content).join('\n')
          if (!text.trim()) return yield* driverFailure(InvalidDriverStateError, 'submit')
          if (recentRunIds.has(input.runId)) return yield* driverFailure(InvalidDriverStateError, 'submit')
          const run = runs.get(input.runId) ?? (yield* startRun(input.runId, 'submit'))
          if (run.submitted) return yield* driverFailure(InvalidDriverStateError, 'submit')
          const acceptance = Deferred.makeUnsafe<NativeAcceptance, AgentDriverFailure>()
          run.acceptance = acceptance
          const uuid = randomUUID()
          messagesByUuid.set(uuid, input.runId)
          const nativeMessage: SDKUserMessage = {
            type: 'user',
            message: {
              role: 'user',
              content: input.attachments?.length
                ? [
                    { type: 'text', text },
                    ...input.attachments.map(attachment => {
                      if (attachment.mediaType.startsWith('image/'))
                        return {
                          type: 'image' as const,
                          source: {
                            type: 'base64' as const,
                            media_type: attachment.mediaType as 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp',
                            data: attachment.content,
                          },
                        }
                      if (attachment.mediaType === 'application/pdf')
                        return {
                          type: 'document' as const,
                          source: {
                            type: 'base64' as const,
                            media_type: 'application/pdf' as const,
                            data: attachment.content,
                          },
                        }
                      return { type: 'text' as const, text: attachmentText(attachment) }
                    }),
                  ]
                : text,
            },
            parent_tool_use_id: null,
            uuid,
          }
          const offered = yield* Queue.offer(inputQueue, nativeMessage)
          if (!offered) return yield* pumpFailure.value ?? driverFailure(DriverDisconnectedError, 'submit')
          run.submitted = true
          recentRunIds.add(input.runId)
          recentRunOrder.push(input.runId)
          if (recentRunOrder.length > RECENT_RUN_ID_LIMIT) {
            const expired = recentRunOrder.shift()
            if (expired !== undefined) recentRunIds.delete(expired)
          }
          // An echo that never comes leaves the outcome unknown: the prompt may already be with the SDK.
          const accepted = yield* Deferred.await(acceptance).pipe(Effect.timeoutOption(CONTROL_TIMEOUT))
          if (accepted._tag === 'None') return yield* driverFailure(OutcomeUncertainError, 'submit')
          return { ...accepted.value }
        }),
      interrupt: (runId: AgentRunId, expectedNativeTurnId?: string) =>
        Effect.gen(function* () {
          if (expectedNativeTurnId !== undefined) return yield* driverFailure(InvalidDriverStateError, 'interrupt')
          const run = runs.get(runId)
          if (!run || run.terminal) return { acknowledged: false, termination: 'unknown' as const }
          const receipt = yield* Effect.tryPromise({
            try: () => query.interrupt(),
            catch: error => driverFailure(DriverDisconnectedError, 'interrupt', error),
          })
          return { acknowledged: receipt !== undefined, termination: 'unknown' as const }
        }),
      steer: () => Effect.fail(unsupportedOperation('steer', 'no-native-operation')),
      respond: (runId: AgentRunId, requestId: string, requestGeneration: number, decision: AgentRequestDecision) =>
        Effect.sync(() => {
          if (requestGeneration !== generation) return { outcome: 'failed' as const }
          const request = pending.get(requestId)
          if (!request || request.runId !== runId || request.generation !== generation)
            return { outcome: 'failed' as const }
          if (!Deferred.doneUnsafe(request.decision, Effect.succeed(decision))) return { outcome: 'failed' as const }
          return { outcome: 'accepted' as const, nativeConfirmation: 'unconfirmed' as const }
        }),
      reconcile: () => Stream.fail(unsupportedOperation('reconcile', 'no-native-operation')),
    } satisfies AgentDriverSession

    return activeSession
  })

export const makeClaudeAgentDriver = (dependencies: ClaudeDriverDependencies = {}) => {
  const sdk = dependencies.sdk ?? defaultClaudeSdk
  // The host's ANTHROPIC_API_KEY, read through Config when a connection opens; it is unwrapped only to pass it on
  // to the Claude process.
  const apiKey: Effect.Effect<string | undefined> = dependencies.apiKey
    ? Effect.sync(dependencies.apiKey)
    : optionalEnvSecret('ANTHROPIC_API_KEY').pipe(
        Effect.map(key => (key === undefined ? undefined : Redacted.value(key))),
        Effect.orDie,
      )
  const id: () => string = dependencies.makeId ?? randomUUID
  const resolveExecutable = dependencies.executablePath ?? resolveInstalledClaudeExecutable

  return Layer.succeed(
    AgentDriver,
    AgentDriver.of({
      driverId: DRIVER_ID,
      accessModes: ['approval-required', 'auto-accept-edits', 'auto', 'full-access'],
      connect: (options: AgentDriverConnectOptions) =>
        Effect.gen(function* () {
          const runtime = options.runtime
          const override = runtime?.executable
          const executablePath = override
            ? resolveInstalledClaudeExecutable(process.platform, () => null, undefined, undefined, override)
            : resolveExecutable()
          if (override && !executablePath) return yield* driverFailure(DriverUnavailableError, 'connect')
          const extraArgs = runtime?.args.length ? claudeExtraArgs(runtime.args) : undefined
          const launch: ClaudeLaunchOptions = {
            env: runtime
              ? harnessSpawnEnvironment(runtime.scrubEnv, runtime.environment, claudeProcessEnvironment(undefined))
              : claudeProcessEnvironment((yield* apiKey) || undefined),
            ...(executablePath ? { pathToClaudeCodeExecutable: executablePath } : {}),
            ...(extraArgs ? { extraArgs } : {}),
          }
          const childScope = yield* Scope.make()
          let connectionClosed = false
          let catalogEfforts: ReadonlyMap<string, ReadonlySet<ClaudeEffortLevel>> | undefined

          const connection: AgentDriverConnection = {
            identity: {
              id: options.connectionId,
              driverId: DRIVER_ID,
              protocolVersion: 'claude-agent-sdk/0.3.270',
              authentication: 'unknown',
            },
            discover: () => Effect.succeed(capabilities),
            discoverPromptCatalog: workspacePath =>
              Effect.gen(function* () {
                const environment = yield* claudeCatalogEnvironmentConfig.pipe(Effect.orDie)
                const catalog = yield* Effect.tryPromise({
                  try: () => discoverClaudePromptCatalog(workspacePath, environment),
                  catch: error => driverFailure(ProtocolError, 'discoverPromptCatalog', error),
                })
                const commands = yield* probeClaudePromptCommands(sdk, workspacePath, launch)
                return normalizeAgentPromptCatalog({ ...catalog, commands: [...commands, ...catalog.commands] })
              }),
            probeCatalog: () =>
              probeClaudeCatalog(sdk, launch).pipe(
                Effect.tap(catalog =>
                  Effect.sync(() => {
                    catalogEfforts = new Map(
                      catalog.models.map(model => [
                        model.id,
                        new Set((model.modes ?? []).map(mode => mode.id).filter(isClaudeEffort)),
                      ]),
                    )
                  }),
                ),
              ),
            openSession: context =>
              Effect.gen(function* () {
                if (connectionClosed) return yield* driverFailure(DriverDisconnectedError, 'openSession')
                if (context.generation < 1) return yield* driverFailure(InvalidDriverStateError, 'openSession')
                const nativeSessionId = id()
                return yield* makeSession(
                  childScope,
                  context,
                  undefined,
                  nativeSessionId,
                  context.generation,
                  sdk,
                  id,
                  launch,
                  catalogEfforts,
                )
              }),
            loadSession: (context, native) =>
              Effect.gen(function* () {
                if (connectionClosed) return yield* driverFailure(DriverDisconnectedError, 'loadSession')
                if (!native.nativeSessionId || native.generation !== context.generation) {
                  return yield* driverFailure(InvalidDriverStateError, 'loadSession')
                }
                return yield* makeSession(
                  childScope,
                  context,
                  native,
                  undefined,
                  native.generation,
                  sdk,
                  id,
                  launch,
                  catalogEfforts,
                )
              }),
            close: deadlineMs =>
              Effect.gen(function* () {
                connectionClosed = true
                const close = Scope.close(childScope, Exit.succeed(undefined))
                const completed = yield* Effect.timeoutOption(close, `${Math.max(0, deadlineMs)} millis`)
                if (completed._tag === 'None') return yield* driverFailure(DriverTimeoutError, 'close')
              }),
          }

          yield* Effect.addFinalizer(() => connection.close(5000).pipe(Effect.ignore))
          return connection
        }),
    }),
  )
}

export const ClaudeAgentDriverLive = makeClaudeAgentDriver()
