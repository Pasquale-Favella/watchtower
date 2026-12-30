import type {
  AgentAccessMode,
  AgentAccount,
  AgentCapabilities,
  AgentConfigOption,
  AgentConnectionIdentity,
  AgentDriverEvent,
  AgentPromptCatalog,
  AgentReconcileEvent,
  AgentRequestDecision,
  AgentSessionIdentity,
} from '@watchtower/shared/schemas/execution'
import { DEFAULT_AGENT_ACCESS_MODE } from '@watchtower/shared/schemas/execution'
import type { ResolvedPromptAttachment } from '@watchtower/shared/schemas/prompt-context'
import type {
  AgentRunId,
  AgentSessionId,
  ConversationId,
  ProjectId,
  TaskId,
  WorkspaceCheckoutId,
} from '@watchtower/shared/schemas/workspace'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import type * as Scope from 'effect/Scope'
import type * as Stream from 'effect/Stream'

export const AgentDriverOperation = Schema.Literals([
  'registerDriver',
  'resolveDriver',
  'connect',
  'discover',
  'discoverPromptCatalog',
  'probeCatalog',
  'prepareSession',
  'openSession',
  'loadSession',
  'events',
  'submit',
  'interrupt',
  'steer',
  'respond',
  'reconcile',
  'close',
])
export type AgentDriverOperation = typeof AgentDriverOperation.Type

/** Native or SDK text never reaches the message; it travels only as `cause`. */
const agentDriverFailureFields = {
  operation: AgentDriverOperation,
  /** `codex`, `claude` or `acp`; absent when raised outside a driver. */
  driver: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}

const subject = (driver: string | undefined) => (driver === undefined ? 'The agent driver' : `The ${driver} driver`)

export class DriverUnavailableError extends Schema.TaggedError<DriverUnavailableError>()(
  'DriverUnavailableError',
  agentDriverFailureFields,
) {
  override get message(): string {
    return `${subject(this.driver)} is unavailable (${this.operation}).`
  }
}

export class AuthenticationRequiredError extends Schema.TaggedError<AuthenticationRequiredError>()(
  'AuthenticationRequiredError',
  agentDriverFailureFields,
) {
  override get message(): string {
    return `${subject(this.driver)} requires authentication (${this.operation}).`
  }
}

export class ProtocolError extends Schema.TaggedError<ProtocolError>()('ProtocolError', agentDriverFailureFields) {
  override get message(): string {
    return `${subject(this.driver)} received an unexpected agent response (${this.operation}).`
  }
}

export class DriverDisconnectedError extends Schema.TaggedError<DriverDisconnectedError>()(
  'DriverDisconnectedError',
  agentDriverFailureFields,
) {
  override get message(): string {
    return `${subject(this.driver)} lost its agent connection (${this.operation}).`
  }
}

/** For example a stale turn, a reused run id, or input the agent refuses. */
export class InvalidDriverStateError extends Schema.TaggedError<InvalidDriverStateError>()(
  'InvalidDriverStateError',
  agentDriverFailureFields,
) {
  override get message(): string {
    return `${subject(this.driver)} rejected the request in its current state (${this.operation}).`
  }
}

export class DriverTimeoutError extends Schema.TaggedError<DriverTimeoutError>()(
  'DriverTimeoutError',
  agentDriverFailureFields,
) {
  override get message(): string {
    return `${subject(this.driver)} timed out (${this.operation}).`
  }
}

/** The agent may or may not have applied the operation; callers must not assume either. */
export class OutcomeUncertainError extends Schema.TaggedError<OutcomeUncertainError>()(
  'OutcomeUncertainError',
  agentDriverFailureFields,
) {
  override get message(): string {
    return `${subject(this.driver)} could not confirm the outcome (${this.operation}).`
  }
}

export const AgentDriverFailure = Schema.Union([
  DriverUnavailableError,
  AuthenticationRequiredError,
  ProtocolError,
  DriverDisconnectedError,
  InvalidDriverStateError,
  DriverTimeoutError,
  OutcomeUncertainError,
])
export type AgentDriverFailure = typeof AgentDriverFailure.Type
export type AgentDriverFailureTag = AgentDriverFailure['_tag']

export type AgentDriverFailureClass =
  | typeof DriverUnavailableError
  | typeof AuthenticationRequiredError
  | typeof ProtocolError
  | typeof DriverDisconnectedError
  | typeof InvalidDriverStateError
  | typeof DriverTimeoutError
  | typeof OutcomeUncertainError

export const isAgentDriverFailure = Schema.is(AgentDriverFailure)
export const isAuthenticationRequiredError = Schema.is(AuthenticationRequiredError)
export const isOutcomeUncertainError = Schema.is(OutcomeUncertainError)

export const UnsupportedAgentOperationReason = Schema.Literals([
  /** For example steering or event replay. */
  'no-native-operation',
  'session-load-not-advertised',
  'image-input-not-advertised',
  'attachment-ids-unsupported',
  /** The input carries transcript history; the native session keeps its own. */
  'transcript-replay-unsupported',
  /** A native slash command such as Codex `/compact` or `/goal`. */
  'command-rejects-attachments',
  'model-not-in-catalog',
  'mode-not-in-catalog',
  'option-not-in-catalog',
  'option-managed-by-access-policy',
])
export type UnsupportedAgentOperationReason = typeof UnsupportedAgentOperationReason.Type

const unsupportedReasonText: Record<UnsupportedAgentOperationReason, string> = {
  'no-native-operation': 'the agent protocol has no native operation for it',
  'session-load-not-advertised': 'the agent did not advertise session loading',
  'image-input-not-advertised': 'the agent did not advertise image input',
  'attachment-ids-unsupported': 'attachment ids cannot be sent to this agent',
  'transcript-replay-unsupported': 'the native session keeps its own history, so only one user message is accepted',
  'command-rejects-attachments': 'this command does not accept attachments',
  'model-not-in-catalog': 'the requested model is not in the session catalog',
  'mode-not-in-catalog': 'the requested mode is not in the session catalog',
  'option-not-in-catalog': 'the requested configuration is not in the session catalog',
  'option-managed-by-access-policy': 'the requested configuration is managed by the access policy',
}

/** Retrying will not help. */
export class UnsupportedAgentOperation extends Schema.TaggedError<UnsupportedAgentOperation>()(
  'UnsupportedAgentOperation',
  {
    operation: Schema.Literals(['openSession', 'loadSession', 'submit', 'interrupt', 'steer', 'respond', 'reconcile']),
    reason: UnsupportedAgentOperationReason,
    /** Absent when raised outside a driver. */
    driver: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return `${subject(this.driver)} does not support this request (${this.operation}): ${unsupportedReasonText[this.reason]}.`
  }
}

export const isUnsupportedAgentOperation = Schema.is(UnsupportedAgentOperation)

export interface AgentSessionContext {
  readonly sessionId: AgentSessionId
  readonly projectId: ProjectId
  readonly taskId: TaskId
  readonly conversationId: ConversationId
  readonly checkoutId: WorkspaceCheckoutId
  readonly workspacePath: string
  readonly generation: number
  readonly modelId?: string | undefined
  readonly modeId?: string | undefined
  readonly configValues?: Readonly<Record<string, string>> | undefined
  /** Absent means the fail-safe default; drivers never widen a missing value. */
  readonly accessMode?: AgentAccessMode | undefined
  readonly runId?: AgentRunId | undefined
  /** Ephemeral loopback endpoints; never persisted with session state. */
  readonly mcpEndpoints?: ReadonlyArray<AgentMcpEndpoint> | undefined
}

export interface AgentMcpEndpoint {
  readonly name: 'watchtower-browser' | 'watchtower-orchestrator' | 'watchtower-ledger' | 'watchtower-director'
  readonly url: string
  readonly token: string
  /** For harnesses that accept only stdio MCP servers. */
  readonly stdio?:
    | {
        readonly command: string
        readonly args: ReadonlyArray<string>
        readonly env: ReadonlyArray<{ readonly name: string; readonly value: string }>
      }
    | undefined
}

export interface NativeSessionReference {
  readonly nativeSessionId: string
  readonly generation: number
}

export interface AgentTurnInput {
  /** A retry uses a fresh Run id. */
  readonly runId: AgentRunId
  readonly messages: ReadonlyArray<{ readonly role: 'user' | 'assistant'; readonly content: string }>
  readonly attachmentIds: ReadonlyArray<string>
  readonly attachments?: ReadonlyArray<ResolvedPromptAttachment>
}

export interface NativeTurnAcceptance {
  readonly nativeTurnId?: string | undefined
  readonly nativeSessionId: string
  readonly generation: number
}

export interface InterruptAcknowledgement {
  readonly acknowledged: boolean
  readonly termination: 'interrupted' | 'stillRunning' | 'unknown'
}

/**
 * The access the agent actually applied. On `different` the Run must not start; absent or
 * `unconfirmed` means the driver cannot observe it.
 */
export type AgentAccessReport =
  | { readonly status: 'confirmed' }
  | { readonly status: 'different'; readonly reported: string }
  | { readonly status: 'unconfirmed' }

export interface DeliveryOutcome {
  /** `accepted` by the local transport does not confirm native execution. */
  readonly outcome: 'accepted' | 'failed' | 'uncertain'
  /** Absent means unconfirmed; only an explicit native acknowledgment confirms. */
  readonly nativeConfirmation?: 'confirmed' | 'unconfirmed' | undefined
  readonly nativeRequestId?: string | undefined
}

export interface NativeSessionSnapshot {
  readonly state: 'idle' | 'running' | 'awaitingRequest' | 'ended' | 'unknown'
  readonly nativeTurnId?: string | undefined
  readonly cursor?: string | undefined
}

export interface AgentDriverSession {
  readonly identity: AgentSessionIdentity
  readonly capabilities: AgentCapabilities
  /** The requested config values the agent took; absent when the driver cannot tell. */
  readonly appliedConfigValues?: Readonly<Record<string, string>> | undefined
  /** Absent means unconfirmed. */
  readonly accessReport?: AgentAccessReport | undefined
  /** Each active Run stream has one consumer. */
  readonly events: (
    runId: AgentRunId,
    afterCursor?: string | undefined,
  ) => Stream.Stream<AgentDriverEvent, AgentDriverFailure>
  readonly submit: (
    input: AgentTurnInput,
  ) => Effect.Effect<NativeTurnAcceptance, AgentDriverFailure | UnsupportedAgentOperation>
  readonly interrupt: (
    runId: AgentRunId,
    expectedNativeTurnId?: string | undefined,
  ) => Effect.Effect<InterruptAcknowledgement, AgentDriverFailure | UnsupportedAgentOperation>
  readonly steer: (
    runId: AgentRunId,
    expectedNativeTurnId: string | undefined,
    message: string,
    attachments?: readonly ResolvedPromptAttachment[],
  ) => Effect.Effect<DeliveryOutcome, AgentDriverFailure | UnsupportedAgentOperation>
  readonly respond: (
    runId: AgentRunId,
    requestId: string,
    generation: number,
    decision: AgentRequestDecision,
  ) => Effect.Effect<DeliveryOutcome, AgentDriverFailure | UnsupportedAgentOperation>
  /** Replayed facts are marked; a replay is not a new turn. */
  readonly reconcile: () => Stream.Stream<AgentReconcileEvent, AgentDriverFailure | UnsupportedAgentOperation>
}

/** `signIn` is present only when the agent reports its account. */
export interface AgentCatalogProbe extends Pick<AgentCapabilities, 'models' | 'modes'> {
  readonly configOptions?: ReadonlyArray<AgentConfigOption> | undefined
  readonly signIn?:
    | {
        readonly status: 'authenticated' | 'unauthenticated'
        readonly account?: AgentAccount | undefined
        readonly message?: string | undefined
      }
    | undefined
}

export interface AgentDriverConnection {
  readonly identity: AgentConnectionIdentity
  readonly discover: () => Effect.Effect<AgentCapabilities, AgentDriverFailure>
  readonly discoverPromptCatalog?: (workspacePath: string) => Effect.Effect<AgentPromptCatalog, AgentDriverFailure>
  /**
   * May open a throwaway native session, so call it only on a connection that is closed right
   * after.
   */
  readonly probeCatalog?: () => Effect.Effect<AgentCatalogProbe, AgentDriverFailure>
  /** Never an implicit fallback from loadSession. */
  readonly openSession: (
    context: AgentSessionContext,
  ) => Effect.Effect<AgentDriverSession, AgentDriverFailure | UnsupportedAgentOperation>
  readonly loadSession: (
    context: AgentSessionContext,
    native: NativeSessionReference,
  ) => Effect.Effect<AgentDriverSession, AgentDriverFailure | UnsupportedAgentOperation>
  readonly close: (deadlineMs: number) => Effect.Effect<void, AgentDriverFailure>
}

export interface AgentDriverConnectOptions {
  /** Never persisted or sent over RPC. */
  readonly runtime?: {
    readonly executable?: string
    readonly cwd?: string
    readonly args: readonly string[]
    readonly scrubEnv: readonly string[]
    readonly environment: Readonly<Record<string, string>>
    readonly customModelIds?: readonly string[]
    /** See `HarnessLaunch.sessionNeedsAccount`. */
    readonly sessionNeedsAccount?: boolean
    /**
     * Runs in the connection's Scope before the process starts; its variables override
     * `environment`.
     */
    readonly prepareEnvironment?: Effect.Effect<Readonly<Record<string, string>>, unknown, Scope.Scope>
  }
  readonly connectionId: string
  /** Never secrets: infrastructure resolves those from `secretReferences`. */
  readonly configuration?: Readonly<Record<string, string>> | undefined
  readonly secretReferences?: ReadonlyArray<string> | undefined
}

export type AgentDriverConnect = (
  options: AgentDriverConnectOptions,
) => Effect.Effect<AgentDriverConnection, AgentDriverFailure, Scope.Scope>

export class AgentDriver extends Context.Service<
  AgentDriver,
  {
    readonly driverId: string
    readonly connect: AgentDriverConnect
    /** Modes the driver enforces natively; absent means approval-required only. */
    readonly accessModes?: ReadonlyArray<AgentAccessMode> | undefined
  }
>()('watchtower/core/AgentDriver') {}

/** An undeclared driver can only prove the fail-safe default. */
export const agentDriverAccessModes = (driver: {
  readonly accessModes?: ReadonlyArray<AgentAccessMode> | undefined
}): Array<AgentAccessMode> => [...(driver.accessModes ?? [DEFAULT_AGENT_ACCESS_MODE])]
