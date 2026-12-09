import { tmpdir } from 'node:os'

import {
  type Agent,
  type Client,
  ClientSideConnection,
  type ContentBlock,
  type InitializeResponse,
  ndJsonStream,
  type PermissionOption,
  PROTOCOL_VERSION,
  RequestError,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type SessionNotification,
  type SessionUpdate,
} from '@agentclientprotocol/sdk'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import { ChildProcessSpawner } from 'effect/process'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as SchemaGetter from 'effect/SchemaGetter'
import * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'

import {
  AgentDriver,
  type AgentDriverConnection,
  type AgentDriverConnectOptions,
  AgentDriverError,
  type AgentDriverSession,
  type AgentSessionContext,
  type AgentTurnInput,
  type DeliveryOutcome,
  type InterruptAcknowledgement,
  type NativeSessionReference,
  UnsupportedAgentOperation,
} from '@/core/ports/agent-driver.js'
import { type JsonRpcTransport, spawnJsonRpcStdio } from '@/infrastructure/agent-harnesses/drivers/json-rpc.js'
import { attachmentText } from '@/infrastructure/agent-harnesses/drivers/prompt-content.js'
import {
  eventBytes,
  makeRunChannel,
  offerRunEvent,
  type RunChannel,
  runChannelEvents,
  type RunChannelLimits,
} from '@/infrastructure/agent-harnesses/drivers/run-channel.js'
import { endpointInstructions, withAcpInstructions } from '@/infrastructure/agent-harnesses/ledger-instructions.js'
import {
  isReadOnlyOrchestratorToolTitle,
  orchestrationAutoApproved,
} from '@/infrastructure/agent-harnesses/orchestration.js'
import {
  acpOrchestrationHarness,
  isSlashCommandPrompt,
  type OrchestrationHarness,
} from '@/infrastructure/agent-harnesses/orchestration-instructions.js'
import type {
  AgentCapabilities,
  AgentDriverEvent,
  AgentPromptCatalog,
  AgentReconcileEvent,
  AgentSessionIdentity,
} from '@/shared/schemas/execution.js'
import { DEFAULT_AGENT_ACCESS_MODE } from '@/shared/schemas/execution.js'
import type { AgentRunId } from '@/shared/schemas/workspace.js'

import { ACP_SCRUBBED_ENVIRONMENT, harnessSpawnEnvironment, shimLaunchArgs } from '../../runtime-settings.js'
import {
  type AcpSessionModelState,
  type AcpSessionModeState,
  browserMcpUnavailable,
  connectionCapabilities,
  type DeclaredEffort,
  declaredEfforts,
  HIDDEN_CONFIG_CATEGORIES,
  initializeCatalog,
  MODEL_EFFORT_CONFIG_ID,
  optionValues,
  orchestratorCapability,
  promptCommands,
  SELECTABLE_MODE_CATEGORIES,
  sessionCapabilities,
  sessionMcpServers,
} from './catalog.js'
import {
  automaticPermission,
  choosePermissionResponse,
  consentResponse,
  type CreateElicitationResponse,
  elicitationFormSchema,
  elicitationRequestSchema,
  elicitationResponse,
  mcpToolApproval,
  permissionOptions,
  questionFields,
  toolMetadata,
  translateUpdate,
} from './translation.js'

const MAX_FRAME_BYTES = 1024 * 1024
const MAX_EVENTS = 128
const MAX_EVENT_BYTES = 2 * 1024 * 1024
const MAX_REPLAY_EVENTS = 128
const MAX_REPLAY_BYTES = 2 * 1024 * 1024
const MAX_COMPLETED_CHANNELS = 32
const MAX_PREPARED_CHANNELS = 32
const REPLAY_CURSOR_PREFIX = 'acp-replay:'
/** How long a poisoned connection waits for the agent to acknowledge session/cancel before closing the transport. */
const POISON_CANCEL_GRACE = '250 millis'
const ACP_RUN_CHANNEL_LIMITS: RunChannelLimits = {
  maxEvents: MAX_EVENTS,
  maxBufferedBytes: MAX_EVENT_BYTES,
  countEventsBy: 'consumed',
}

const nonBlank = Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1))
const parsedJson = Schema.String.pipe(
  Schema.decodeTo(Schema.Unknown, {
    decode: SchemaGetter.parseJson(),
    encode: SchemaGetter.stringifyJson(),
  }),
)
const jsonStringArray = Schema.decodeTo(Schema.Array(Schema.String))(parsedJson)
const driverConfigurationSchema = Schema.Struct({
  command: nonBlank,
  argsJson: Schema.optional(jsonStringArray),
  nodeRuntime: Schema.optional(Schema.Literal('electron')),
})

export interface AcpDriverFactoryOptions {
  /** Trusted Electron executable for bundled ACP entries; Node mode is rejected when absent. */
  readonly runtimeExecutable?: string
  /** Immutable variable-name policy. Values are inherited from the parent process, never copied here. */
  readonly scrubEnvironment?: ReadonlyArray<string>
  /** Explicitly retain named inherited API-key variables that are scrubbed by default. */
  readonly preserveEnvironment?: ReadonlyArray<string>
}

export type AcpTransportFactory = (
  options: AgentDriverConnectOptions,
) => Effect.Effect<JsonRpcTransport, AgentDriverError, Scope.Scope>

export interface AcpDriverDependencies {
  readonly transportFactory: AcpTransportFactory
  readonly clientVersion?: string
}

/** Runs an Effect from an SDK callback with the context the connection captured when it opened. */
type ConnectionRunner = <A, E>(effect: Effect.Effect<A, E>) => Promise<A>

interface AcpRunChannel {
  readonly runId: AgentRunId
  readonly events: RunChannel
  failure?: AgentDriverError | undefined
  ended: boolean
  submitted: boolean
  consumerAttached: boolean
}

interface ActiveRun {
  readonly id: AgentRunId
  readonly channel: AcpRunChannel
  readonly completion: Promise<void>
  readonly complete: () => void
  nativeTurnId?: string | undefined
  cancelRequested: boolean
}

interface PendingPermission {
  readonly kind: 'permission'
  readonly id: string
  readonly runId: AgentRunId
  readonly generation: number
  readonly nativeSessionId: string
  readonly options: ReadonlyArray<PermissionOption>
  readonly resolve: (response: RequestPermissionResponse) => void
  answered: boolean
}

interface PendingQuestion extends Omit<PendingPermission, 'kind' | 'options' | 'resolve'> {
  readonly kind: 'question'
  readonly questions: NonNullable<ReturnType<typeof questionFields>>
  readonly form: Schema.Schema.Type<typeof elicitationFormSchema>
  readonly resolve: (response: CreateElicitationResponse) => void
}

/** An MCP tool approval sent as a field-less elicitation; it takes consent, not answers. */
interface PendingConsent extends Omit<PendingPermission, 'kind' | 'options' | 'resolve'> {
  readonly kind: 'consent'
  readonly resolve: (response: CreateElicitationResponse) => void
}

type PendingRequest = PendingPermission | PendingQuestion | PendingConsent

interface ReplayRecord {
  readonly cursor: string
  readonly event: AgentDriverEvent
  readonly bytes: number
}

interface AcpSessionState {
  readonly context: AgentSessionContext
  readonly nativeSessionId: string
  readonly identity: AgentSessionIdentity
  readonly browserMcpUnavailable: boolean
  readonly queues: Map<AgentRunId, AcpRunChannel>
  /** Open tool calls that are orchestration tools. Their later updates usually omit the title that names them. */
  readonly orchestrationToolCalls: Set<string>
  /** The guidance that rides ahead of the next prompt of a session this connection opened with the ledger or orchestrator attached. */
  endpointInstructionsPending: string | null
  readonly completedRuns: Array<AgentRunId>
  readonly permissions: Map<string, PendingRequest>
  readonly replay: Array<ReplayRecord>
  replayBytes: number
  replaying: boolean
  activeRun?: ActiveRun | undefined
  requestSequence: number
  eventSequence: number
  liveCapabilities: AgentCapabilities
  configOptions: ReadonlyArray<SessionConfigOption>
  modeState?: AcpSessionModeState | undefined
  modelState?: AcpSessionModelState | undefined
  acceptRequests: boolean
  closed: boolean
  poison: (error: AgentDriverError) => Effect.Effect<void>
}

interface AcpStateRef {
  readonly runPromise: ConnectionRunner
  current?: AcpSessionState
  /** Native IDs of disposable catalog probe sessions. */
  probes?: Set<string>
  promptCatalogProbe?: {
    readonly earlyCommands: Map<string, AgentPromptCatalog['commands']>
    readonly waiters: Map<string, (commands: AgentPromptCatalog['commands']) => void>
  }
}

interface AcpConnectionState {
  readonly identity: AgentDriverConnection['identity']
  readonly connection: ClientSideConnection
  readonly transport: JsonRpcTransport
  readonly runPromise: ConnectionRunner
  readonly loadSessionSupported: boolean
  /** Which delegation guidance this agent reads: Claude and Codex agents defer MCP tools behind their own lookups. */
  readonly orchestrationHarness: OrchestrationHarness
  readonly browserMcpHttpSupported: boolean
  readonly initializeModels?: AcpSessionModelState | undefined
  readonly initializeModes?: AcpSessionModeState | undefined
  session?: AcpSessionState | undefined
  closed: boolean
  transportClosed: boolean
}

function toDriverError(
  error: unknown,
  fallback: ConstructorParameters<typeof AgentDriverError>[0]['code'] = 'protocol-error',
): AgentDriverError {
  if (error instanceof AgentDriverError) return error
  if (error instanceof RequestError && error.code === -32000) {
    return new AgentDriverError({ code: 'authentication-required', message: 'ACP agent requires authentication.' })
  }
  if (error instanceof RequestError && error.code === -32800) {
    return new AgentDriverError({
      code: 'disconnected',
      message: 'ACP request was cancelled or the connection closed.',
    })
  }
  return new AgentDriverError({ code: fallback, message: 'ACP operation failed before its outcome was confirmed.' })
}

function unsupported(
  operation: ConstructorParameters<typeof UnsupportedAgentOperation>[0]['operation'],
  message: string,
) {
  return new UnsupportedAgentOperation({ operation, message })
}

/**
 * Answers an MCP tool approval by the Run's access mode, as tool permissions are: orchestration tools outside
 * approval-required, reading orchestration tools always, ledger tools always, and any tool under full access.
 * Otherwise the user decides.
 */
async function requestToolConsent(
  stateRef: AcpStateRef,
  request: Schema.Schema.Type<typeof elicitationRequestSchema>,
  approval: { readonly toolName: string; readonly orchestration: boolean; readonly ledger: boolean },
): Promise<CreateElicitationResponse> {
  const state = stateRef.current
  const run = state?.activeRun
  if (
    !state ||
    !run ||
    state.closed ||
    !state.acceptRequests ||
    (request.sessionId != null && request.sessionId !== state.nativeSessionId)
  ) {
    return { action: 'cancel' }
  }
  const accessMode = state.context.accessMode ?? DEFAULT_AGENT_ACCESS_MODE
  const automatic =
    accessMode === 'full-access' ||
    approval.ledger ||
    (approval.orchestration &&
      (orchestrationAutoApproved(accessMode) || isReadOnlyOrchestratorToolTitle(approval.toolName)))
  if (automatic) return { action: 'accept', content: {} }
  const id = `acp-request-${++state.requestSequence}`
  let resolve!: (response: CreateElicitationResponse) => void
  const response = new Promise<CreateElicitationResponse>(res => {
    resolve = res
  })
  state.permissions.set(id, {
    kind: 'consent',
    id,
    runId: run.id,
    generation: state.context.generation,
    nativeSessionId: state.nativeSessionId,
    resolve,
    answered: false,
  })
  try {
    await stateRef.runPromise(
      emitEvent(state, {
        kind: 'requestPending',
        request: {
          requestId: id,
          runId: run.id,
          sessionId: state.context.sessionId,
          generation: state.context.generation,
          kind: 'approval',
          prompt: request.message,
          options: [
            {
              id: 'allow-once',
              label: 'Allow once',
              scope: 'once',
              kind: 'allow',
              decision: { kind: 'approve', optionId: 'allow-once' },
            },
            { id: 'decline', label: 'Decline', kind: 'deny', decision: { kind: 'deny' } },
            { id: 'cancel', label: 'Cancel turn', kind: 'deny', decision: { kind: 'cancel' } },
          ],
          questions: [],
          tool: { category: approval.orchestration ? 'delegation' : 'mcp', description: request.message },
          ...(request.toolCallId ? { toolCallId: request.toolCallId } : {}),
          ...(request.requestId ? { nativeRequestId: request.requestId } : {}),
        },
      }),
    )
  } catch {
    state.permissions.delete(id)
    return { action: 'cancel' }
  }
  return response.finally(() => {
    state.permissions.delete(id)
  })
}
/**
 * An agent may publish reasoning effort only for the model its session is on (OpenCode does), so the
 * catalog probe asks every model in turn on disposable sessions. The first few answers decide whether the
 * agent has per-model efforts at all, so an agent without them pays almost nothing; the rest is bounded
 * by a deadline and a model that did not answer in time simply keeps no declared efforts.
 */
const MODEL_EFFORT_SESSION_LIMIT = 8
const MODEL_EFFORT_DISCOVERY_SAMPLE = 4
const MODEL_EFFORT_PROBE_DEADLINE = '3 seconds'
const MODEL_EFFORT_REQUEST_DEADLINE = '1 second'

/**
 * Reads the per-model reasoning efforts of an agent that publishes them only for the session's current
 * model. Each answer arrives as the session config options after a model switch; results are collected in
 * `found`, which keeps whatever answered before the caller's deadline.
 */
function probeModelEfforts(
  client: ClientSideConnection,
  modelOptionId: string,
  modelIds: ReadonlyArray<string>,
  onSession: (sessionId: string) => void,
  found: Map<string, ReadonlyArray<DeclaredEffort>>,
): Effect.Effect<void> {
  const ask = (sessionId: string, modelId: string) =>
    Effect.tryPromise({
      try: () =>
        client.setSessionConfigOption({
          sessionId: sessionId as never,
          configId: modelOptionId as never,
          value: modelId as never,
        }),
      catch: () => undefined,
    }).pipe(
      Effect.timeoutOption(MODEL_EFFORT_REQUEST_DEADLINE),
      Effect.map(Option.getOrUndefined),
      Effect.flatMap(updated =>
        Effect.sync(() => {
          const efforts = declaredEfforts(updated?.configOptions ?? [])
          if (efforts.length > 0) found.set(modelId, efforts)
        }),
      ),
      Effect.ignore,
    )
  const open = () =>
    Effect.tryPromise({ try: () => client.newSession({ cwd: tmpdir(), mcpServers: [] }), catch: () => undefined }).pipe(
      Effect.catchCause(() => Effect.succeed(undefined)),
    )
  return Effect.gen(function* () {
    const sample = yield* open()
    if (!sample) return
    onSession(sample.sessionId)
    yield* Effect.forEach(modelIds.slice(0, MODEL_EFFORT_DISCOVERY_SAMPLE), modelId => ask(sample.sessionId, modelId), {
      discard: true,
    })
    const remaining = modelIds.slice(MODEL_EFFORT_DISCOVERY_SAMPLE)
    if (found.size === 0 || remaining.length === 0) return
    const extra = yield* Effect.forEach(
      Array.from({ length: Math.min(MODEL_EFFORT_SESSION_LIMIT - 1, remaining.length) }),
      open,
      { concurrency: 'unbounded' },
    )
    for (const session of extra) if (session) onSession(session.sessionId)
    const sessions = [sample.sessionId, ...extra.flatMap(session => (session ? [session.sessionId] : []))]
    yield* Effect.forEach(
      sessions,
      (sessionId, index) =>
        Effect.forEach(
          remaining.filter((_, position) => position % sessions.length === index),
          modelId => ask(sessionId, modelId),
          { discard: true },
        ),
      { concurrency: 'unbounded', discard: true },
    )
  })
}

function emptyEventChannel(runId: AgentRunId): Effect.Effect<AcpRunChannel, never> {
  return Effect.map(makeRunChannel(ACP_RUN_CHANNEL_LIMITS), (events): AcpRunChannel => ({
    runId,
    events,
    ended: false,
    submitted: false,
    consumerAttached: false,
  }))
}

function failChannel(channel: AcpRunChannel, error: AgentDriverError): Effect.Effect<void> {
  return Effect.gen(function* () {
    if (channel.ended) return
    channel.failure = error
    channel.ended = true
    yield* Queue.fail(channel.events.queue, error)
  })
}

function endChannel(channel: AcpRunChannel): Effect.Effect<void> {
  return Effect.gen(function* () {
    if (channel.ended) return
    channel.ended = true
    yield* Queue.end(channel.events.queue)
  })
}

function makeRunChannelStream(channel: AcpRunChannel): Stream.Stream<AgentDriverEvent, AgentDriverError> {
  return Stream.unwrap(
    Effect.sync(() => {
      if (channel.consumerAttached)
        return Stream.fail(
          new AgentDriverError({
            code: 'invalid-state',
            message: 'ACP run events have a single application ingestor.',
          }),
        )
      channel.consumerAttached = true
      return runChannelEvents(channel.events).pipe(
        Stream.ensuring(
          Effect.sync(() => {
            channel.consumerAttached = false
          }),
        ),
      )
    }),
  )
}

function guardFrameSize(input: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  let frameBytes = 0
  const guard = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      for (const byte of chunk) {
        if (byte === 10) frameBytes = 0
        else if (++frameBytes > MAX_FRAME_BYTES) {
          controller.error(
            new AgentDriverError({ code: 'protocol-error', message: 'ACP frame exceeded the configured byte limit.' }),
          )
          return
        }
      }
      controller.enqueue(chunk)
    },
  })
  return input.pipeThrough(guard)
}

function recordReplay(state: AcpSessionState, event: AgentDriverEvent): void {
  const bytes = eventBytes(event)
  if (state.replay.length >= MAX_REPLAY_EVENTS || state.replayBytes + bytes > MAX_REPLAY_BYTES) {
    throw new AgentDriverError({
      code: 'protocol-error',
      message: 'ACP session history replay exceeded its bounded buffer.',
    })
  }
  state.eventSequence += 1
  const cursor = `${REPLAY_CURSOR_PREFIX}${state.eventSequence}`
  state.replay.push({ cursor, event, bytes })
  state.replayBytes += bytes
}

/**
 * Records an event in the history replay while a session loads, otherwise offers it to the active run. An event past
 * the run's bounded buffer fails the run and poisons the connection.
 */
function emitEvent(state: AcpSessionState, event: AgentDriverEvent): Effect.Effect<void, AgentDriverError> {
  return Effect.gen(function* () {
    if (state.closed) return yield* new AgentDriverError({ code: 'disconnected', message: 'ACP session is closed.' })
    if (state.replaying) {
      yield* Effect.try({ try: () => recordReplay(state, event), catch: error => toDriverError(error) })
      return
    }
    const activeRun = state.activeRun
    if (!activeRun) return
    const channel = activeRun.channel
    const offered = yield* offerRunEvent(channel.events, event)
    if (offered === 'count-exceeded' || offered === 'bytes-exceeded') {
      const error = new AgentDriverError({
        code: 'protocol-error',
        message: 'ACP event buffer exceeded its bounded capacity.',
      })
      yield* failChannel(channel, error)
      yield* state.poison(error)
      return yield* error
    }
  })
}

function optionsForSession(response: {
  readonly configOptions?: ReadonlyArray<SessionConfigOption> | null
  readonly modes?: AcpSessionModeState | null
  readonly models?: AcpSessionModelState | null
}): ReadonlyArray<SessionConfigOption> {
  return response.configOptions ?? []
}

function selectSessionOptions(
  client: ClientSideConnection,
  sessionId: string,
  context: AgentSessionContext,
  response: {
    readonly configOptions?: ReadonlyArray<SessionConfigOption> | null
    readonly modes?: AcpSessionModeState | null
    readonly models?: AcpSessionModelState | null
  },
  customModelIds: readonly string[] = [],
): Effect.Effect<ReadonlyArray<SessionConfigOption>, AgentDriverError | UnsupportedAgentOperation> {
  return Effect.gen(function* () {
    let configOptions = optionsForSession(response)
    const sessionDefaults = configOptions
    // The model goes first: an agent such as OpenCode offers different effort levels per model.
    if (context.modelId) {
      const custom = customModelIds.includes(context.modelId)
      const nativeModel = response.models?.availableModels.find(model => model.modelId === context.modelId)
      const modelOptions = configOptions.filter(option => option.category === 'model')
      const configModel =
        configOptions.find(
          option => option.category === 'model' && optionValues(option).some(item => item.value === context.modelId),
        ) ?? (custom && modelOptions.length === 1 ? modelOptions[0] : undefined)
      if (configModel) {
        const updated = yield* Effect.tryPromise({
          try: () =>
            client.setSessionConfigOption({
              sessionId: sessionId as never,
              configId: configModel.id,
              value: context.modelId as never,
            }),
          catch: error => toDriverError(error),
        })
        configOptions = updated.configOptions?.length ? updated.configOptions : configOptions
      } else if ((nativeModel || custom) && typeof client.unstable_setSessionModel === 'function') {
        yield* Effect.tryPromise({
          try: () =>
            client.unstable_setSessionModel({ sessionId: sessionId as never, modelId: context.modelId as never }),
          catch: error => toDriverError(error),
        })
      } else {
        return yield* unsupported('openSession', 'Requested model is not present in the ACP session catalog.')
      }
    }
    if (context.modeId) {
      const configuredMode = configOptions.find(
        option =>
          SELECTABLE_MODE_CATEGORIES.includes(option.category ?? '') &&
          optionValues(option).some(item => item.value === context.modeId),
      )
      const nativeMode = response.modes?.availableModes.find(mode => mode.id === context.modeId)
      const modeOverridden =
        configuredMode !== undefined && Object.hasOwn(context.configValues ?? {}, configuredMode.id)
      if (modeOverridden) {
        // The explicit config value is applied below and takes precedence over the general mode selection.
      } else if (configuredMode) {
        const updated = yield* Effect.tryPromise({
          try: () =>
            client.setSessionConfigOption({
              sessionId: sessionId as never,
              configId: configuredMode.id,
              value: context.modeId as never,
            }),
          catch: error => toDriverError(error),
        })
        configOptions = updated.configOptions?.length ? updated.configOptions : configOptions
      } else if (nativeMode) {
        yield* Effect.tryPromise({
          try: () => client.setSessionMode({ sessionId: sessionId as never, modeId: context.modeId as never }),
          catch: error => toDriverError(error),
        })
      } else {
        return yield* unsupported('openSession', 'Requested mode is not present in the ACP session catalog.')
      }
    }
    for (const [configId, value] of Object.entries(context.configValues ?? {})) {
      if (HIDDEN_CONFIG_CATEGORIES.has(configOptions.find(option => option.id === configId)?.category ?? '')) {
        return yield* unsupported('openSession', 'Requested ACP configuration option is managed by access policy.')
      }
      if (configId === 'acp-session-mode') {
        if (!response.modes?.availableModes.some(mode => mode.id === value)) {
          return yield* unsupported('openSession', 'Requested ACP mode is not present in the session catalog.')
        }
        yield* Effect.tryPromise({
          try: () => client.setSessionMode({ sessionId: sessionId as never, modeId: value as never }),
          catch: error => toDriverError(error),
        })
        continue
      }
      const option = configOptions.find(candidate => candidate.id === configId)
      if (!option || !optionValues(option).some(choice => choice.value === value)) {
        // Effort levels belong to the model: one the selected model does not offer leaves its own default in place.
        const known = option ?? sessionDefaults.find(candidate => candidate.id === configId)
        const modelBound = known ? known.category === 'thought_level' : MODEL_EFFORT_CONFIG_ID.test(configId)
        if (context.modelId && modelBound) continue
        return yield* unsupported('openSession', 'Requested ACP configuration is not present in the session catalog.')
      }
      const updated = yield* Effect.tryPromise({
        try: () => client.setSessionConfigOption({ sessionId: sessionId as never, configId, value: value as never }),
        catch: error => toDriverError(error),
      })
      if (updated.configOptions?.length) configOptions = updated.configOptions
    }
    return configOptions
  })
}

function mapPromptContent(
  input: AgentTurnInput,
  images: boolean,
): Effect.Effect<Array<ContentBlock>, UnsupportedAgentOperation> {
  if (input.attachmentIds.length > 0) {
    return Effect.fail(
      unsupported('submit', 'ACP attachments need a content resolver; attachment IDs cannot be sent as text.'),
    )
  }
  if (input.messages.length !== 1 || input.messages[0]?.role !== 'user') {
    return Effect.fail(
      unsupported(
        'submit',
        'ACP accepts one user message per prompt; conversation history must remain in the loaded native session.',
      ),
    )
  }
  if (!images && input.attachments?.some(item => item.mediaType.startsWith('image/')))
    return Effect.fail(unsupported('submit', 'This ACP agent did not advertise image input.'))
  const content: ContentBlock[] = [{ type: 'text', text: input.messages[0].content }]
  for (const attachment of input.attachments ?? []) {
    if (attachment.mediaType.startsWith('image/'))
      content.push({ type: 'image', mimeType: attachment.mediaType, data: attachment.content })
    else content.push({ type: 'text', text: attachmentText(attachment) })
  }
  return Effect.succeed(content)
}

function makeClient(stateRef: AcpStateRef): Client {
  return {
    requestPermission: async params => {
      const state = stateRef.current
      const run = state?.activeRun
      if (!state || !run || state.closed || !state.acceptRequests || params.sessionId !== state.nativeSessionId) {
        return { outcome: { outcome: 'cancelled' } }
      }
      const automatic = automaticPermission(
        state.context.accessMode ?? DEFAULT_AGENT_ACCESS_MODE,
        params,
        state.context.mcpEndpoints,
      )
      if (automatic) return automatic
      const id = `acp-request-${++state.requestSequence}`
      let resolve!: (response: RequestPermissionResponse) => void
      const response = new Promise<RequestPermissionResponse>(res => {
        resolve = res
      })
      const pending: PendingPermission = {
        kind: 'permission',
        id,
        runId: run.id,
        generation: state.context.generation,
        nativeSessionId: state.nativeSessionId,
        options: params.options,
        resolve,
        answered: false,
      }
      state.permissions.set(id, pending)
      try {
        await stateRef.runPromise(
          emitEvent(state, {
            kind: 'requestPending',
            request: {
              requestId: id,
              runId: run.id,
              sessionId: state.context.sessionId,
              generation: state.context.generation,
              kind: 'approval',
              prompt: params.toolCall.title ?? 'The agent requests permission to run a tool.',
              options: permissionOptions(params.options),
              questions: [],
              toolCallId: params.toolCall.toolCallId,
              tool: toolMetadata(params.toolCall),
            },
          }),
        )
      } catch {
        state.permissions.delete(id)
        return { outcome: { outcome: 'cancelled' } }
      }
      return response.finally(() => {
        state.permissions.delete(id)
      })
    },
    extMethod: async (method, params) => {
      if (method !== 'elicitation/create' && method !== 'session/elicitation' && method !== '_session/elicitation') {
        throw RequestError.methodNotFound(method)
      }
      const decoded = Schema.decodeUnknownOption(elicitationRequestSchema)(params)
      if (decoded._tag === 'None' || decoded.value.mode !== 'form' || decoded.value.requestedSchema === undefined)
        return { action: 'decline' }
      const toolApproval = mcpToolApproval(decoded.value, stateRef.current?.context.mcpEndpoints)
      if (toolApproval) return requestToolConsent(stateRef, decoded.value, toolApproval)
      const form = Schema.decodeUnknownOption(elicitationFormSchema)(decoded.value.requestedSchema)
      if (form._tag === 'None') return { action: 'decline' }
      const questions = questionFields(form.value, decoded.value.message)
      if (!questions) return { action: 'decline' }
      const state = stateRef.current
      const run = state?.activeRun
      if (
        !state ||
        !run ||
        state.closed ||
        !state.acceptRequests ||
        (decoded.value.sessionId != null && decoded.value.sessionId !== state.nativeSessionId)
      ) {
        return { action: 'cancel' }
      }
      const id = `acp-request-${++state.requestSequence}`
      let resolve!: (response: CreateElicitationResponse) => void
      const response = new Promise<CreateElicitationResponse>(res => {
        resolve = res
      })
      const pending: PendingQuestion = {
        kind: 'question',
        id,
        runId: run.id,
        generation: state.context.generation,
        nativeSessionId: state.nativeSessionId,
        questions,
        form: form.value,
        resolve,
        answered: false,
      }
      state.permissions.set(id, pending)
      try {
        await stateRef.runPromise(
          emitEvent(state, {
            kind: 'requestPending',
            request: {
              requestId: id,
              runId: run.id,
              sessionId: state.context.sessionId,
              generation: state.context.generation,
              kind: 'question',
              prompt: decoded.value.message,
              cancelDecision: { kind: 'cancel' },
              questions,
              ...(decoded.value.toolCallId ? { toolCallId: decoded.value.toolCallId } : {}),
              ...(decoded.value.requestId ? { nativeRequestId: decoded.value.requestId } : {}),
            },
          }),
        )
      } catch {
        state.permissions.delete(id)
        return { action: 'cancel' }
      }
      return response.finally(() => {
        state.permissions.delete(id)
      })
    },
    sessionUpdate: async (notification: SessionNotification) => {
      if (stateRef.probes?.has(notification.sessionId)) {
        const probe = stateRef.promptCatalogProbe
        if (probe && notification.update.sessionUpdate === 'available_commands_update') {
          const commands = promptCommands(notification.update.availableCommands)
          probe.earlyCommands.set(notification.sessionId, commands)
          probe.waiters.get(notification.sessionId)?.(commands)
        }
        return
      }
      if (stateRef.promptCatalogProbe) {
        if (notification.update.sessionUpdate === 'available_commands_update') {
          stateRef.promptCatalogProbe.earlyCommands.set(
            notification.sessionId,
            promptCommands(notification.update.availableCommands),
          )
        }
        return
      }
      const state = stateRef.current
      if (!state || state.closed || notification.sessionId !== state.nativeSessionId) {
        throw new Error('ACP sent an update for an unrelated native session.')
      }
      const updates = translateUpdate(notification.update, state)
      await stateRef.runPromise(Effect.forEach(updates, event => emitEvent(state, event), { discard: true }))
    },
  }
}

function failPendingPermissions(state: AcpSessionState): void {
  for (const [id, pending] of state.permissions) {
    if (!pending.answered) {
      pending.answered = true
      if (pending.kind === 'permission') pending.resolve({ outcome: { outcome: 'cancelled' } })
      else pending.resolve({ action: 'cancel' })
    }
    state.permissions.delete(id)
  }
}

function makeSessionState(
  context: AgentSessionContext,
  nativeSessionId: string,
  loadSessionSupported: boolean,
  browserMcpUnavailable: boolean,
  replaying: boolean,
): AcpSessionState {
  return {
    context,
    nativeSessionId,
    identity: { nativeSessionId, generation: context.generation },
    browserMcpUnavailable,
    queues: new Map(),
    orchestrationToolCalls: new Set(),
    endpointInstructionsPending: null,
    completedRuns: [],
    permissions: new Map(),
    replay: [],
    replayBytes: 0,
    replaying,
    requestSequence: 0,
    eventSequence: 0,
    liveCapabilities: connectionCapabilities(loadSessionSupported),
    configOptions: [],
    acceptRequests: true,
    closed: false,
    poison: () => Effect.void,
  }
}

function retainCompletedRun(state: AcpSessionState, runId: AgentRunId): void {
  if (!state.completedRuns.includes(runId)) state.completedRuns.push(runId)
  while (state.completedRuns.length > MAX_COMPLETED_CHANNELS) {
    const oldest = state.completedRuns.shift()
    if (oldest) state.queues.delete(oldest)
  }
}

function releaseActiveRun(state: AcpSessionState, active: ActiveRun): Effect.Effect<void> {
  return Effect.sync(() => {
    if (state.activeRun === active) state.activeRun = undefined
    failPendingPermissions(state)
    retainCompletedRun(state, active.id)
    active.complete()
  })
}

function closeAcpConnection(connection: AcpConnectionState, deadlineMs: number): Effect.Effect<void, AgentDriverError> {
  return Effect.gen(function* () {
    if (connection.transportClosed) return
    connection.closed = true
    const session = connection.session
    if (session) {
      session.acceptRequests = false
      failPendingPermissions(session)
      const active = session.activeRun
      if (active) {
        active.cancelRequested = true
        const result = yield* Effect.gen(function* () {
          yield* Effect.tryPromise({
            try: () => connection.connection.cancel({ sessionId: session.nativeSessionId as never }),
            catch: error => toDriverError(error),
          }).pipe(Effect.ignore)
          yield* Effect.promise(() => active.completion)
        }).pipe(Effect.interruptible, Effect.timeoutOption(`${Math.max(0, deadlineMs)} millis`))
        if (result._tag === 'None') {
          yield* failChannel(
            active.channel,
            new AgentDriverError({ code: 'timeout', message: 'ACP prompt did not drain before connection close.' }),
          )
        }
      }
      session.closed = true
    }
    connection.transportClosed = true
    yield* connection.transport.close(deadlineMs).pipe(Effect.mapError(error => toDriverError(error, 'disconnected')))
  })
}

function sessionInterface(
  client: ClientSideConnection,
  connection: AcpConnectionState,
  state: AcpSessionState,
): AgentDriverSession {
  const errorStream = (code: ConstructorParameters<typeof AgentDriverError>[0]['code'], message: string) =>
    Stream.fail(new AgentDriverError({ code, message }))
  return {
    identity: state.identity,
    get capabilities() {
      return state.liveCapabilities
    },
    events: (runId, afterCursor) => {
      if (afterCursor !== undefined) {
        return errorStream(
          'outcome-uncertain',
          'ACP cannot resume a live turn from an event cursor; use the application event store.',
        )
      }
      return Stream.unwrap(
        Effect.gen(function* () {
          let channel = state.queues.get(runId)
          if (!channel) {
            const preparedCount = Array.from(state.queues.values()).filter(candidate => !candidate.submitted).length
            if (preparedCount >= MAX_PREPARED_CHANNELS) {
              return Stream.fail(
                new AgentDriverError({
                  code: 'invalid-state',
                  message: 'ACP prepared event channel limit has been reached.',
                }),
              )
            }
            channel = yield* emptyEventChannel(runId)
            state.queues.set(runId, channel)
          }
          const runEvents = makeRunChannelStream(channel)
          return state.browserMcpUnavailable
            ? Stream.concat(
                Stream.make({
                  kind: 'nativeNotice' as const,
                  message:
                    'Embedded browser tools are unavailable because this ACP agent did not advertise HTTP MCP support.',
                }),
                runEvents,
              )
            : runEvents
        }),
      )
    },
    submit: input => {
      let claimedRun: ActiveRun | undefined
      let promptPromise: Promise<Awaited<ReturnType<ClientSideConnection['prompt']>>> | undefined
      let promptSettled = false
      let submitExited = false
      let terminalRecorded = false
      const finishAfterPrompt = (
        result?: Awaited<ReturnType<ClientSideConnection['prompt']>>,
        promptError?: unknown,
      ) => {
        const active = claimedRun
        if (!active) return
        const finalize = Effect.gen(function* () {
          if (!terminalRecorded) {
            if (result?.stopReason === 'cancelled') {
              yield* emitEvent(state, { kind: 'turnInterrupted' }).pipe(Effect.ignore)
              yield* endChannel(active.channel)
            } else {
              const error = toDriverError(
                promptError ?? new Error('ACP submit fiber ended before native prompt completion.'),
                'outcome-uncertain',
              )
              yield* failChannel(active.channel, error)
            }
          }
          yield* releaseActiveRun(state, active)
        })
        void connection.runPromise(finalize).catch(() => undefined)
      }
      const submitEffect = Effect.gen(function* () {
        if (state.closed || connection.closed)
          return yield* new AgentDriverError({ code: 'disconnected', message: 'ACP connection is closed.' })
        if (input.runId.length === 0)
          return yield* new AgentDriverError({ code: 'invalid-state', message: 'Run identity is required.' })
        if (state.activeRun)
          return yield* new AgentDriverError({
            code: 'invalid-state',
            message: 'This ACP session already has an active prompt.',
          })
        let channel = state.queues.get(input.runId)
        if (channel?.submitted)
          return yield* new AgentDriverError({
            code: 'invalid-state',
            message: 'An ACP Run ID cannot be submitted twice.',
          })
        const content = yield* mapPromptContent(input, state.liveCapabilities.promptContent?.images === true)
        const prompt = input.messages[0]?.content ?? ''
        const pendingGuidance = state.endpointInstructionsPending
        const instructed = pendingGuidance !== null && !isSlashCommandPrompt(prompt)
        if (instructed) content[0] = { type: 'text', text: withAcpInstructions(prompt, pendingGuidance) }
        if (!channel) channel = yield* emptyEventChannel(input.runId)
        channel.submitted = true
        const completed = yield* Effect.sync(() => {
          let complete!: () => void
          const completion = new Promise<void>(resolve => {
            complete = resolve
          })
          return { completion, complete }
        })
        const active: ActiveRun = {
          id: input.runId,
          channel,
          completion: completed.completion,
          complete: completed.complete,
          cancelRequested: false,
        }
        claimedRun = active
        state.activeRun = active
        state.queues.set(input.runId, channel)
        yield* emitEvent(state, { kind: 'turnStarted' })
        if (instructed) state.endpointInstructionsPending = null
        promptPromise = client.prompt({ sessionId: state.nativeSessionId as never, prompt: content })
        void promptPromise.then(
          result => {
            promptSettled = true
            if (submitExited) finishAfterPrompt(result)
          },
          error => {
            promptSettled = true
            if (submitExited) finishAfterPrompt(undefined, error)
          },
        )
        const result = yield* Effect.tryPromise({
          try: () => promptPromise as Promise<Awaited<ReturnType<ClientSideConnection['prompt']>>>,
          catch: error => toDriverError(error),
        }).pipe(
          Effect.tapError(error =>
            Effect.gen(function* () {
              terminalRecorded = true
              yield* failChannel(channel, error)
            }),
          ),
        )

        if (result.usage) {
          yield* emitEvent(state, {
            kind: 'usageReported',
            semantics: 'final',
            scope: 'run',
            revision: `acp-final:${state.eventSequence + 1}`,
            inputTokens: result.usage.inputTokens,
            outputTokens: result.usage.outputTokens,
          })
        }
        if (result.stopReason === 'end_turn') {
          yield* emitEvent(state, { kind: 'turnCompleted' })
        } else if (result.stopReason === 'cancelled') {
          yield* emitEvent(state, { kind: 'turnInterrupted' })
          terminalRecorded = true
        } else {
          const message = `ACP prompt stopped with ${result.stopReason}; this is not a successful completion.`
          yield* emitEvent(state, { kind: 'turnFailed', message })
          const error = new AgentDriverError({ code: 'outcome-uncertain', message })
          yield* failChannel(channel, error)
          terminalRecorded = true
          return yield* new AgentDriverError({ code: 'outcome-uncertain', message })
        }
        terminalRecorded = true
        yield* endChannel(channel)
        return {
          nativeSessionId: state.nativeSessionId,
          generation: state.context.generation,
        }
      })
      return submitEffect.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            submitExited = true
            if (!claimedRun) return
            failPendingPermissions(state)
            if (!promptPromise || promptSettled) {
              finishAfterPrompt()
            } else {
              void client.cancel({ sessionId: state.nativeSessionId as never }).catch(() => undefined)
            }
          }),
        ),
      )
    },
    interrupt: (runId, expectedNativeTurnId) =>
      Effect.gen(function* () {
        const active = state.activeRun
        if (!active || active.id !== runId || state.closed) {
          return yield* new AgentDriverError({
            code: 'invalid-state',
            message: 'There is no active ACP prompt for this Run.',
          })
        }
        if (expectedNativeTurnId !== undefined && active.nativeTurnId !== expectedNativeTurnId) {
          return yield* new AgentDriverError({
            code: 'invalid-state',
            message: 'The expected ACP native turn is stale.',
          })
        }
        active.cancelRequested = true
        failPendingPermissions(state)
        yield* Effect.tryPromise({
          try: () => client.cancel({ sessionId: state.nativeSessionId as never }),
          catch: error => toDriverError(error),
        })
        return { acknowledged: true, termination: 'unknown' } satisfies InterruptAcknowledgement
      }),
    steer: () => Effect.fail(unsupported('steer', 'ACP has no standard operation for steering an active prompt.')),
    respond: (runId, requestId, generation, decision) =>
      Effect.gen(function* () {
        const pending = state.permissions.get(requestId)
        if (
          !pending ||
          pending.answered ||
          pending.runId !== runId ||
          pending.generation !== generation ||
          generation !== state.context.generation ||
          pending.nativeSessionId !== state.nativeSessionId ||
          state.activeRun?.id !== runId
        ) {
          return yield* new AgentDriverError({
            code: 'invalid-state',
            message: 'ACP permission request is stale or belongs to another Run.',
          })
        }
        if (
          pending.kind === 'question' &&
          decision.kind !== 'answers' &&
          decision.kind !== 'cancel' &&
          decision.kind !== 'deny'
        ) {
          return yield* new AgentDriverError({
            code: 'invalid-state',
            message: 'ACP elicitation needs answers, a denial, or a cancellation.',
          })
        }
        if (pending.kind === 'consent') {
          const response = consentResponse(decision)
          if (!response)
            return yield* new AgentDriverError({
              code: 'invalid-state',
              message: 'An MCP tool approval takes allow, decline or cancel.',
            })
          pending.answered = true
          pending.resolve(response)
        } else if (pending.kind === 'permission') {
          const response = choosePermissionResponse(pending.options, decision)
          if (!response)
            return yield* new AgentDriverError({
              code: 'invalid-state',
              message: 'Decision does not match a current ACP permission option.',
            })
          pending.answered = true
          pending.resolve(response)
        } else {
          const response = elicitationResponse(decision, pending.questions, pending.form)
          if (!response)
            return yield* new AgentDriverError({
              code: 'invalid-state',
              message: 'Answers do not match the current ACP elicitation schema.',
            })
          pending.answered = true
          pending.resolve(response)
        }
        state.permissions.delete(requestId)
        yield* emitEvent(state, { kind: 'requestResolved', requestId, decision })
        return { outcome: 'accepted', nativeConfirmation: 'unconfirmed' } satisfies DeliveryOutcome
      }),
    reconcile: () =>
      state.liveCapabilities.reconcile.support === 'supported'
        ? Stream.fromIterable(
            state.replay.map(
              record => ({ cursor: record.cursor, replay: true, event: record.event }) satisfies AgentReconcileEvent,
            ),
          )
        : Stream.fail(unsupported('reconcile', 'This ACP agent did not advertise session/load.')),
  }
}

function createConnection(
  options: AgentDriverConnectOptions,
  transport: JsonRpcTransport,
  clientVersion: string,
): Effect.Effect<AgentDriverConnection, AgentDriverError, Scope.Scope> {
  return Effect.gen(function* () {
    // Captured once for the SDK callbacks; the connection Scope stays out so a callback never borrows it.
    const connectionScope = yield* Scope.Scope
    const effectContext = Context.omit(Scope.Scope)(yield* Effect.context<Scope.Scope>())
    const runPromise: ConnectionRunner = Effect.runPromiseWith(effectContext)
    let transportClosed = false
    yield* Effect.addFinalizer(() => {
      if (transportClosed) return Effect.void
      transportClosed = true
      return transport.close(1000).pipe(Effect.ignore)
    })
    const stateRef: AcpStateRef = { runPromise }
    const readable = yield* Stream.toReadableStreamEffect(transport.input, { strategy: { highWaterMark: 32 } })
    const writable = new WritableStream<Uint8Array>({
      write: bytes => {
        if (bytes.byteLength > 8 * MAX_FRAME_BYTES) {
          throw new AgentDriverError({
            code: 'protocol-error',
            message: 'ACP outgoing frame exceeded the configured byte limit.',
          })
        }
        return runPromise(transport.write(bytes)).catch(error => {
          throw toDriverError(error, 'disconnected')
        })
      },
    })
    const wire = ndJsonStream(writable, guardFrameSize(readable) as Parameters<typeof ndJsonStream>[1])
    const client = new ClientSideConnection(() => makeClient(stateRef), wire)
    const initialized = yield* Effect.tryPromise({
      try: () =>
        client.initialize({
          protocolVersion: PROTOCOL_VERSION,
          clientInfo: { name: 'watchtower', version: clientVersion },
          clientCapabilities: { elicitation: { form: {} } } as never,
        }),
      catch: error => toDriverError(error, 'driver-unavailable'),
    })
    if (initialized.protocolVersion !== PROTOCOL_VERSION) {
      return yield* new AgentDriverError({
        code: 'protocol-error',
        message: 'ACP peer negotiated an unsupported protocol version.',
      })
    }
    const loadSessionSupported = initialized.agentCapabilities?.loadSession === true
    const browserMcpHttpSupported = initialized.agentCapabilities?.mcpCapabilities?.http === true
    const initializeStates = initializeCatalog(initialized._meta)
    const connectionState: AcpConnectionState = {
      identity: {
        id: options.connectionId,
        driverId: 'acp',
        protocolVersion: String(initialized.protocolVersion),
        authentication: 'unknown',
      },
      connection: client,
      transport,
      runPromise,
      loadSessionSupported,
      orchestrationHarness: acpOrchestrationHarness(initialized.agentInfo?.name, initialized.agentInfo?.title),
      browserMcpHttpSupported,
      initializeModels: initializeStates.models ?? undefined,
      initializeModes: initializeStates.modes ?? undefined,
      closed: false,
      get transportClosed() {
        return transportClosed
      },
      set transportClosed(value: boolean) {
        transportClosed = value
      },
    }
    /**
     * Fails the active run and tears the connection down: the native session gets a short grace period to acknowledge
     * the cancel, then the transport closes. The teardown runs as a fiber of the connection scope.
     */
    const poisonConnection = (session: AcpSessionState, error: AgentDriverError): Effect.Effect<void> =>
      Effect.suspend(() => {
        if (connectionState.closed) return Effect.void
        connectionState.closed = true
        session.closed = true
        session.acceptRequests = false
        failPendingPermissions(session)
        const active = session.activeRun
        const failActive = active ? failChannel(active.channel, error) : Effect.void
        if (transportClosed)
          return Effect.asVoid(Effect.forkIn(failActive, connectionScope, { startImmediately: true }))
        const forceClose = Effect.suspend(() => {
          if (transportClosed) return Effect.void
          transportClosed = true
          return transport.close(1000).pipe(
            Effect.ignore,
            Effect.ensuring(
              Effect.sync(() => {
                if (!active) return
                if (session.activeRun === active) session.activeRun = undefined
                retainCompletedRun(session, active.id)
                active.complete()
              }),
            ),
          )
        })
        const cancelThenClose = Effect.tryPromise(() =>
          client.cancel({ sessionId: session.nativeSessionId as never }),
        ).pipe(Effect.ignore, Effect.timeoutOption(POISON_CANCEL_GRACE), Effect.ensuring(forceClose))
        return Effect.asVoid(
          Effect.forkIn(Effect.andThen(failActive, cancelThenClose), connectionScope, { startImmediately: true }),
        )
      })
    client.signal.addEventListener('abort', () => {
      connectionState.closed = true
      const session = connectionState.session
      if (session) {
        session.closed = true
        failPendingPermissions(session)
        if (session.activeRun) {
          const error = new AgentDriverError({
            code: 'disconnected',
            message: 'ACP connection closed during a prompt.',
          })
          void runPromise(failChannel(session.activeRun.channel, error)).finally(() => {
            const active = session.activeRun
            if (active) {
              session.activeRun = undefined
              retainCompletedRun(session, active.id)
              active.complete()
            }
          })
        }
      }
    })
    yield* Effect.addFinalizer(() => closeAcpConnection(connectionState, 1000).pipe(Effect.ignore))

    const open = (context: AgentSessionContext, native?: NativeSessionReference) =>
      Effect.gen(function* () {
        if (connectionState.closed)
          return yield* new AgentDriverError({ code: 'disconnected', message: 'ACP connection is closed.' })
        if (connectionState.session)
          return yield* new AgentDriverError({
            code: 'invalid-state',
            message: 'An ACP connection owns one native session at a time.',
          })
        if (
          context.generation < 1 ||
          !Number.isInteger(context.generation) ||
          context.workspacePath.trim().length === 0
        ) {
          return yield* new AgentDriverError({
            code: 'invalid-state',
            message: 'ACP session requires a valid generation and resolved workspace path.',
          })
        }
        if (native && !connectionState.loadSessionSupported) {
          return yield* unsupported('loadSession', 'The ACP agent did not advertise session/load.')
        }
        const restore = native !== undefined
        if (native && (native.nativeSessionId.trim().length === 0 || native.generation !== context.generation)) {
          return yield* new AgentDriverError({
            code: 'invalid-state',
            message: 'ACP load requires the exact native session and current generation.',
          })
        }
        let state = native
          ? makeSessionState(
              context,
              native.nativeSessionId,
              connectionState.loadSessionSupported,
              browserMcpUnavailable(context, connectionState.browserMcpHttpSupported),
              true,
            )
          : undefined
        if (state) {
          state.poison = error => poisonConnection(state as AcpSessionState, error)
          stateRef.current = state
          connectionState.session = state
        }
        const response = yield* Effect.tryPromise({
          try: async () => {
            if (restore) {
              if (typeof client.loadSession !== 'function')
                throw new AgentDriverError({
                  code: 'protocol-error',
                  message: 'The negotiated ACP session/load method is unavailable.',
                })
              const loaded = await client.loadSession({
                sessionId: native.nativeSessionId as never,
                cwd: context.workspacePath,
                mcpServers: sessionMcpServers(context, connectionState.browserMcpHttpSupported),
              })
              return { ...loaded, sessionId: native.nativeSessionId }
            }
            return client.newSession({
              cwd: context.workspacePath,
              mcpServers: sessionMcpServers(context, connectionState.browserMcpHttpSupported),
            })
          },
          catch: error => toDriverError(error),
        }).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              if (state) state.replaying = false
            }),
          ),
          Effect.tapError(() => {
            if (state) {
              state.closed = true
              stateRef.current = undefined
              connectionState.session = undefined
            }
            return Effect.void
          }),
        )
        const catalogResponse = {
          ...response,
          models: response.models ?? connectionState.initializeModels,
          modes: response.modes ?? connectionState.initializeModes,
        }
        if (native && response.sessionId !== native.nativeSessionId) {
          return yield* new AgentDriverError({
            code: 'protocol-error',
            message: 'ACP loaded a different native session identity.',
          })
        }
        state ??= makeSessionState(
          context,
          response.sessionId,
          connectionState.loadSessionSupported,
          browserMcpUnavailable(context, connectionState.browserMcpHttpSupported),
          false,
        )
        // A loaded session gets it too: it may predate the guidance, and its agent process is new to this endpoint.
        state.endpointInstructionsPending =
          endpointInstructions(
            connectionState.orchestrationHarness,
            sessionMcpServers(context, connectionState.browserMcpHttpSupported),
          ) ?? null
        state.liveCapabilities = {
          ...state.liveCapabilities,
          promptContent: { images: initialized.agentCapabilities?.promptCapabilities?.image === true, files: true },
          delegation: orchestratorCapability(context, connectionState.browserMcpHttpSupported),
        }
        state.poison = error => poisonConnection(state as AcpSessionState, error)
        state.replaying = false
        state.liveCapabilities = { ...state.liveCapabilities, ...sessionCapabilities(catalogResponse) }
        state.configOptions = catalogResponse.configOptions ?? []
        state.modeState = catalogResponse.modes ?? undefined
        state.modelState = catalogResponse.models ?? undefined
        stateRef.current = state
        connectionState.session = state
        const attachedState = state
        const selectedConfigOptions = yield* selectSessionOptions(
          client,
          response.sessionId,
          context,
          catalogResponse,
          options.runtime?.customModelIds,
        ).pipe(
          Effect.tapError(error =>
            Effect.gen(function* () {
              attachedState.closed = true
              stateRef.current = undefined
              connectionState.session = undefined
              yield* closeAcpConnection(connectionState, 1000).pipe(Effect.ignore)
              if (error instanceof UnsupportedAgentOperation) return
            }),
          ),
        )
        state.configOptions = selectedConfigOptions
        if (context.modeId && state.modeState?.availableModes.some(mode => mode.id === context.modeId)) {
          state.modeState = { ...state.modeState, currentModeId: context.modeId }
        }
        for (const [configId, value] of Object.entries(context.configValues ?? {})) {
          if (configId === 'acp-session-mode' && state.modeState) {
            state.modeState = { ...state.modeState, currentModeId: value }
          }
          const selectedOption = state.configOptions.find(option => option.id === configId)
          if (selectedOption?.category === 'mode' && state.modeState?.availableModes.some(mode => mode.id === value)) {
            state.modeState = { ...state.modeState, currentModeId: value }
          }
          state.configOptions = state.configOptions.map(option =>
            option.id === configId && optionValues(option).some(choice => choice.value === value)
              ? { ...option, currentValue: value }
              : option,
          )
        }
        state.liveCapabilities = {
          ...state.liveCapabilities,
          ...sessionCapabilities({
            configOptions: state.configOptions,
            modes: state.modeState,
            models: state.modelState,
          }),
        }
        return sessionInterface(client, connectionState, state)
      })

    return {
      identity: connectionState.identity,
      discover: () =>
        Effect.succeed({
          ...connectionCapabilities(
            connectionState.loadSessionSupported,
            initialized.agentCapabilities?.promptCapabilities?.image === true,
          ),
          ...sessionCapabilities(initializeStates),
        }),
      discoverPromptCatalog: workspacePath =>
        Effect.gen(function* () {
          if (connectionState.closed || connectionState.session)
            return yield* new AgentDriverError({
              code: 'invalid-state',
              message: 'ACP prompt catalogs are discovered only on an idle connection.',
            })
          const probe = {
            earlyCommands: new Map<string, AgentPromptCatalog['commands']>(),
            waiters: new Map<string, (commands: AgentPromptCatalog['commands']) => void>(),
          }
          stateRef.promptCatalogProbe = probe
          const response = yield* Effect.tryPromise({
            try: () => client.newSession({ cwd: workspacePath, mcpServers: [] }),
            catch: error => toDriverError(error),
          })
          ;(stateRef.probes ??= new Set()).add(response.sessionId)
          const discovered = probe.earlyCommands.get(response.sessionId)
          if (discovered) return { skills: [], skillsComplete: false, commands: discovered }
          const commands = yield* Effect.tryPromise({
            try: () =>
              new Promise<AgentPromptCatalog['commands']>(resolve => {
                probe.waiters.set(response.sessionId, resolve)
                const commands = probe.earlyCommands.get(response.sessionId)
                if (commands) resolve(commands)
              }),
            catch: error => toDriverError(error),
          }).pipe(
            Effect.timeoutOption('3 seconds'),
            Effect.map(result => (Option.isSome(result) ? result.value : [])),
          )
          return { skills: [], skillsComplete: false, commands }
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              stateRef.promptCatalogProbe = undefined
            }),
          ),
        ),
      openSession: context => open(context),
      probeCatalog: () =>
        Effect.gen(function* () {
          if (connectionState.closed || connectionState.session)
            return yield* new AgentDriverError({
              code: 'invalid-state',
              message: 'ACP catalogs are probed only on an idle connection.',
            })
          const response = yield* Effect.tryPromise({
            try: () => client.newSession({ cwd: tmpdir(), mcpServers: [] }),
            catch: error => toDriverError(error),
          })
          ;(stateRef.probes ??= new Set()).add(response.sessionId)
          const capabilities = sessionCapabilities({
            ...response,
            models: response.models ?? connectionState.initializeModels,
            modes: response.modes ?? connectionState.initializeModes,
          })
          const configOptions = response.configOptions ?? []
          // The probe switches models by option id, so the gate is on the id itself: `category` is an optional
          // protocol hint, while OpenCode publishes its model option under the fixed id `model`.
          const modelOptionId = configOptions.find(option => option.id === 'model')?.id
          const modelEffortsArePerModel =
            declaredEfforts(configOptions).length === 0 && modelOptionId !== undefined && capabilities.models.length > 0
          if (!modelEffortsArePerModel) return capabilities
          const found = new Map<string, ReadonlyArray<DeclaredEffort>>()
          yield* probeModelEfforts(
            client,
            modelOptionId,
            capabilities.models.map(model => model.id),
            sessionId => (stateRef.probes ??= new Set()).add(sessionId),
            found,
          ).pipe(Effect.timeoutOption(MODEL_EFFORT_PROBE_DEADLINE), Effect.ignore)
          if (found.size === 0) return capabilities
          return {
            ...capabilities,
            models: capabilities.models.map(model => {
              const efforts = found.get(model.id)
              return efforts === undefined ? model : { ...model, modes: efforts }
            }),
          }
        }),
      loadSession: (context, native) => open(context, native),
      close: deadlineMs => closeAcpConnection(connectionState, deadlineMs),
    } satisfies AgentDriverConnection
  })
}

export function makeAcpDriver(dependencies: AcpDriverDependencies): AgentDriver['Service'] {
  return AgentDriver.of({
    driverId: 'acp',
    accessModes: ['approval-required', 'auto-accept-edits', 'auto', 'full-access'],
    connect: options =>
      dependencies.transportFactory(options).pipe(
        Effect.mapError(error =>
          error instanceof AgentDriverError ? error : toDriverError(error, 'driver-unavailable'),
        ),
        Effect.flatMap(transport => createConnection(options, transport, dependencies.clientVersion ?? '0.0.0')),
      ),
  })
}

function defaultTransportFactory(
  spawner: Context.Service.Shape<typeof ChildProcessSpawner.ChildProcessSpawner>,
  scrubEnvironment: ReadonlyArray<string>,
  runtimeExecutable?: string,
): AcpTransportFactory {
  const schema = driverConfigurationSchema.check(
    Schema.makeFilter(
      configuration =>
        configuration.nodeRuntime === undefined ||
        configuration.command === runtimeExecutable ||
        'Electron Node mode requires the trusted runtime executable.',
    ),
  )
  return options => {
    const configuration = Schema.decodeUnknownResult(schema)(options.configuration ?? {})
    if (configuration._tag === 'Failure') {
      return Effect.fail(
        new AgentDriverError({
          code: 'invalid-state',
          message: 'ACP connection needs a valid command and JSON argument list.',
        }),
      )
    }
    const { command, argsJson = [], nodeRuntime } = configuration.success
    const runtime = options.runtime
    const args = [...argsJson, ...shimLaunchArgs(command, runtime?.args ?? [])]
    // Per-process resources (a private temp directory, say) live in the connection's Scope.
    return (runtime?.prepareEnvironment ?? Effect.succeed({})).pipe(
      Effect.flatMap(prepared => {
        const env = runtime
          ? harnessSpawnEnvironment([...scrubEnvironment, ...runtime.scrubEnv, 'ELECTRON_RUN_AS_NODE'], {
              ...(nodeRuntime ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
              ...runtime.environment,
              ...prepared,
            })
          : acpSpawnEnvironment(scrubEnvironment, nodeRuntime)
        return spawnJsonRpcStdio(command, args, { cwd: runtime?.cwd, env, extendEnv: runtime === undefined })
      }),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.mapError(
        () =>
          new AgentDriverError({
            code: 'driver-unavailable',
            message: 'ACP process could not be started.',
          }),
      ),
    )
  }
}

/** Apply the fixed inherited-environment policy and the one supported bundled-runtime setting. */
export function acpSpawnEnvironment(
  scrubEnvironment: ReadonlyArray<string> = ACP_SCRUBBED_ENVIRONMENT,
  nodeRuntime?: 'electron',
): Record<string, string> {
  const env = Object.fromEntries(Array.from(scrubEnvironment, name => [name, undefined])) as unknown as Record<
    string,
    string
  >
  env.ELECTRON_RUN_AS_NODE = undefined as unknown as string
  if (nodeRuntime === 'electron') env.ELECTRON_RUN_AS_NODE = '1'
  return env
}

export const layerAcpAgentDriver = (factoryOptions: AcpDriverFactoryOptions = {}) =>
  Layer.effect(
    AgentDriver,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const scrub = new Set(factoryOptions.scrubEnvironment ?? ACP_SCRUBBED_ENVIRONMENT)
      for (const name of factoryOptions.preserveEnvironment ?? []) scrub.delete(name)
      return makeAcpDriver({
        transportFactory: defaultTransportFactory(spawner, [...scrub], factoryOptions.runtimeExecutable),
      })
    }),
  )

export const acpDriverLimits = Object.freeze({
  maxFrameBytes: MAX_FRAME_BYTES,
  maxEvents: MAX_EVENTS,
  maxEventBytes: MAX_EVENT_BYTES,
  maxReplayEvents: MAX_REPLAY_EVENTS,
  maxReplayBytes: MAX_REPLAY_BYTES,
  maxCompletedChannels: MAX_COMPLETED_CHANNELS,
})

export type AcpTestAgent = Agent
export type AcpInitializedPeer = InitializeResponse
export type AcpSupportedUpdate = SessionUpdate
export type AcpAgentClient = Client
export type AcpRequestPermissionOptions = PermissionOption[]
export type AcpConnectionFactory = (
  toClient: (agent: Agent) => Client,
  stream: Parameters<typeof ndJsonStream>[0] extends never ? never : import('@agentclientprotocol/sdk').Stream,
) => ClientSideConnection
