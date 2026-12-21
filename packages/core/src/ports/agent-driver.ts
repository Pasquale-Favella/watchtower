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

/** The driver or session operation a failure happened in. Bounded, so it can name the failure in logs. */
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

/**
 * Attributes every driver failure carries. The message is derived from them; native or SDK text never reaches it,
 * so the underlying exception, when there is one, travels only as `cause`.
 */
const agentDriverFailureFields = {
  operation: AgentDriverOperation,
  /** The driver id (`codex`, `claude`, `acp`); absent when the failure is raised outside a driver. */
  driver: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}

const subject = (driver: string | undefined) => (driver === undefined ? 'The agent driver' : `The ${driver} driver`)

/** The agent process or SDK could not be started or reached. */
export class DriverUnavailableError extends Schema.TaggedError<DriverUnavailableError>()(
  'DriverUnavailableError',
  agentDriverFailureFields,
) {
  override get message(): string {
    return `${subject(this.driver)} is unavailable (${this.operation}).`
  }
}

/** The agent refused the operation until the user signs in. */
export class AuthenticationRequiredError extends Schema.TaggedError<AuthenticationRequiredError>()(
  'AuthenticationRequiredError',
  agentDriverFailureFields,
) {
  override get message(): string {
    return `${subject(this.driver)} requires authentication (${this.operation}).`
  }
}

/** The agent answered with something the driver does not understand, or broke a protocol limit. */
export class ProtocolError extends Schema.TaggedError<ProtocolError>()('ProtocolError', agentDriverFailureFields) {
  override get message(): string {
    return `${subject(this.driver)} received an unexpected agent response (${this.operation}).`
  }
}

/** The connection or session closed under the operation. */
export class DriverDisconnectedError extends Schema.TaggedError<DriverDisconnectedError>()(
  'DriverDisconnectedError',
  agentDriverFailureFields,
) {
  override get message(): string {
    return `${subject(this.driver)} lost its agent connection (${this.operation}).`
  }
}

/** The request does not fit the session's current state: a stale turn, a reused run id, input the agent refuses. */
export class InvalidDriverStateError extends Schema.TaggedError<InvalidDriverStateError>()(
  'InvalidDriverStateError',
  agentDriverFailureFields,
) {
  override get message(): string {
    return `${subject(this.driver)} rejected the request in its current state (${this.operation}).`
  }
}

/** The operation did not finish within its deadline. */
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

/** Every expected driver failure. Ports name the union; callers that care about the kind use `catchTags`. */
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

/** One of the failure classes, for helpers that build a failure of a caller-chosen kind. */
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

/** Why a session cannot do an operation. Bounded, so the message is a fixed sentence per reason. */
export const UnsupportedAgentOperationReason = Schema.Literals([
  /** The protocol or SDK has no native operation for it (steering, event replay). */
  'no-native-operation',
  /** The agent did not advertise the capability (ACP `session/load`). */
  'session-load-not-advertised',
  /** The agent did not advertise image input. */
  'image-input-not-advertised',
  /** Attachment ids need a content transport the driver does not have. */
  'attachment-ids-unsupported',
  /** The input carries transcript history; the native session keeps its own. */
  'transcript-replay-unsupported',
  /** A native slash command (Codex `/compact`, `/goal`) that takes no attachments. */
  'command-rejects-attachments',
  /** The requested model is not in the session catalog. */
  'model-not-in-catalog',
  /** The requested mode is not in the session catalog. */
  'mode-not-in-catalog',
  /** The requested configuration option is not in the session catalog. */
  'option-not-in-catalog',
  /** The requested configuration option is owned by the access policy. */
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

/**
 * The session cannot do the operation at all; retrying will not help. Carries the same bounded attributes as a driver
 * failure plus a reason code, and the message is derived from them.
 */
export class UnsupportedAgentOperation extends Schema.TaggedError<UnsupportedAgentOperation>()(
  'UnsupportedAgentOperation',
  {
    operation: Schema.Literals(['openSession', 'loadSession', 'submit', 'interrupt', 'steer', 'respond', 'reconcile']),
    reason: UnsupportedAgentOperationReason,
    /** The driver id (`codex`, `claude`, `acp`); absent when raised outside a driver. */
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
  /** Absent is treated as the fail-safe default; drivers never widen a missing value. */
  readonly accessMode?: AgentAccessMode | undefined
  /** The Agent Run this session serves. Immutable for the dispatch. */
  readonly runId?: AgentRunId | undefined
  /** Ephemeral loopback MCP endpoints, acquired in the Driver Connection scope. Never persisted with session state. */
  readonly mcpEndpoints?: ReadonlyArray<AgentMcpEndpoint> | undefined
}

export interface AgentMcpEndpoint {
  readonly name: 'watchtower-browser' | 'watchtower-orchestrator' | 'watchtower-ledger'
  readonly url: string
  readonly token: string
  /** Stdio bridge for harnesses that accept only stdio MCP servers. */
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
  /** Immutable application identity. A retry uses a fresh Run ID. */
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
 * What the native agent reported about the access it applied when a session was opened or loaded. `confirmed` means
 * the native policy matches the requested mode; `different` means it does not, and the Run must not start; absent or
 * `unconfirmed` means the driver cannot observe the native policy.
 */
export type AgentAccessReport =
  | { readonly status: 'confirmed' }
  | { readonly status: 'different'; readonly reported: string }
  | { readonly status: 'unconfirmed' }

export interface DeliveryOutcome {
  /** Acceptance by the local handler/transport does not confirm native execution. */
  readonly outcome: 'accepted' | 'failed' | 'uncertain'
  /** Omission means unconfirmed; only an explicit native acknowledgment may confirm delivery. */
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
  /** Absent is treated as unconfirmed. */
  readonly accessReport?: AgentAccessReport | undefined
  /** One application-owned ingestor consumes each active run stream. */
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
  /** Reconciliation explicitly marks replayed facts; replay is not a new turn. */
  readonly reconcile: () => Stream.Stream<AgentReconcileEvent, AgentDriverFailure | UnsupportedAgentOperation>
}

/** What a catalog probe learned. `signIn` is present only when the agent reports its account. */
export interface AgentCatalogProbe extends Pick<AgentCapabilities, 'models' | 'modes'> {
  readonly configOptions?: ReadonlyArray<AgentConfigOption> | undefined
  readonly signIn?:
    | {
        readonly status: 'authenticated' | 'unauthenticated'
        readonly account?: AgentAccount | undefined
        /** Shown to the user when the agent needs attention. */
        readonly message?: string | undefined
      }
    | undefined
}

export interface AgentDriverConnection {
  readonly identity: AgentConnectionIdentity
  readonly discover: () => Effect.Effect<AgentCapabilities, AgentDriverFailure>
  /** Provider-native skill and slash-command catalog for the selected checkout. */
  readonly discoverPromptCatalog?: (workspacePath: string) => Effect.Effect<AgentPromptCatalog, AgentDriverFailure>
  /**
   * Disposable probe for the model and mode catalogs a passive discover cannot report, and the signed-in account
   * when the agent exposes one. It may open a throwaway native session, so only connection inspection calls it,
   * on a connection it closes right after.
   */
  readonly probeCatalog?: () => Effect.Effect<AgentCatalogProbe, AgentDriverFailure>
  /** Start a fresh native conversation. No implicit fallback from loadSession. */
  readonly openSession: (
    context: AgentSessionContext,
  ) => Effect.Effect<AgentDriverSession, AgentDriverFailure | UnsupportedAgentOperation>
  /** Load an existing native conversation by its exact identity. */
  readonly loadSession: (
    context: AgentSessionContext,
    native: NativeSessionReference,
  ) => Effect.Effect<AgentDriverSession, AgentDriverFailure | UnsupportedAgentOperation>
  /** Drain and close resources owned by this connection within the caller's Scope. */
  readonly close: (deadlineMs: number) => Effect.Effect<void, AgentDriverFailure>
}

export interface AgentDriverConnectOptions {
  /** Main-only launch inputs, never persisted or sent over RPC. */
  readonly runtime?: {
    readonly executable?: string
    readonly cwd?: string
    readonly args: readonly string[]
    readonly scrubEnv: readonly string[]
    readonly environment: Readonly<Record<string, string>>
    readonly customModelIds?: readonly string[]
    /** Runs in the connection's Scope before the process starts; its variables are layered over `environment`. */
    readonly prepareEnvironment?: Effect.Effect<Readonly<Record<string, string>>, unknown, Scope.Scope>
  }
  readonly connectionId: string
  /** Non-secret settings only. Secrets are resolved by infrastructure from references. */
  readonly configuration?: Readonly<Record<string, string>> | undefined
  readonly secretReferences?: ReadonlyArray<string> | undefined
}

export type AgentDriverConnect = (
  options: AgentDriverConnectOptions,
) => Effect.Effect<AgentDriverConnection, AgentDriverFailure, Scope.Scope>

/** Core-facing session protocol. Implementations own protocol and process details in infrastructure. */
export class AgentDriver extends Context.Service<
  AgentDriver,
  {
    readonly driverId: string
    readonly connect: AgentDriverConnect
    /** Access modes the driver enforces natively. Omission declares approval-required only. */
    readonly accessModes?: ReadonlyArray<AgentAccessMode> | undefined
  }
>()('watchtower/core/AgentDriver') {}

/** Declared access modes as a fresh array; an undeclared driver can only prove the fail-safe default. */
export const agentDriverAccessModes = (driver: {
  readonly accessModes?: ReadonlyArray<AgentAccessMode> | undefined
}): Array<AgentAccessMode> => [...(driver.accessModes ?? [DEFAULT_AGENT_ACCESS_MODE])]
