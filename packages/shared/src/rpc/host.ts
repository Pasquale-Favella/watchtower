import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { updateStatusSchema } from '../schemas/updates.js'
import {
  agentSessionIdSchema,
  conversationIdSchema,
  projectIdSchema,
  taskIdSchema,
  workspaceCheckoutIdSchema,
} from '../schemas/workspace.js'
import { StartScan } from './native.js'

/**
 * The desktop shell and the Watchtower server talk over two authenticated loopback connections (ADR 0060). On one the
 * shell is a client of the server (ServerHostRpcGroup); on the other it serves what only a native shell can do
 * (HostCapabilityRpcGroup): the OS secret store, file dialogs, revealing a file and the Workspace browser.
 */

const hostCapabilityMessages = {
  unavailable: 'The desktop shell is not available.',
  cancelled: 'The desktop shell cancelled the request.',
  failed: 'The desktop shell could not complete the request.',
} as const

/** A host capability failed or no desktop shell is attached. The shell logs the cause; only the code crosses. */
export class HostCapabilityError extends Schema.TaggedError<HostCapabilityError>()('HostCapabilityError', {
  code: Schema.Literals(['unavailable', 'cancelled', 'failed']),
}) {
  override get message(): string {
    return hostCapabilityMessages[this.code]
  }
}

export const hostFileFilterSchema = Schema.Struct({
  name: Schema.String,
  extensions: Schema.Array(Schema.String),
})

export const hostOpenDialogSchema = Schema.Struct({
  title: Schema.String,
  target: Schema.Literals(['file', 'directory']),
  filters: Schema.optional(Schema.Array(hostFileFilterSchema)),
})
export type HostOpenDialog = Schema.Schema.Type<typeof hostOpenDialogSchema>

export const hostSaveDialogSchema = Schema.Struct({
  title: Schema.String,
  defaultPath: Schema.String,
  filters: Schema.optional(Schema.Array(hostFileFilterSchema)),
})
export type HostSaveDialog = Schema.Schema.Type<typeof hostSaveDialogSchema>

/** The Agent Session a browser endpoint serves: the Task's browser tabs and the checkout uploads may come from. */
export const hostBrowserSessionSchema = Schema.Struct({
  sessionId: agentSessionIdSchema,
  projectId: projectIdSchema,
  taskId: taskIdSchema,
  conversationId: conversationIdSchema,
  checkoutId: workspaceCheckoutIdSchema,
  workspacePath: Schema.String,
  generation: Schema.Int,
})
export type HostBrowserSession = Schema.Schema.Type<typeof hostBrowserSessionSchema>

/** A loopback MCP endpoint the shell serves for one Agent Session. */
export const hostMcpEndpointSchema = Schema.Struct({
  url: Schema.String,
  token: Schema.String,
})
export type HostMcpEndpoint = Schema.Schema.Type<typeof hostMcpEndpointSchema>

/** Served by the desktop shell; the server is the client. */
export const HostCapabilityRpcGroup = RpcGroup.make(
  Rpc.make('host:secret:available', { success: Schema.Boolean }),
  Rpc.make('host:secret:encrypt', {
    payload: { plaintext: Schema.String },
    success: Schema.String,
    error: HostCapabilityError,
  }),
  Rpc.make('host:secret:decrypt', {
    payload: { ciphertext: Schema.String },
    success: Schema.String,
    error: HostCapabilityError,
  }),
  Rpc.make('host:dialog:open', {
    payload: hostOpenDialogSchema,
    success: Schema.NullOr(Schema.String),
    error: HostCapabilityError,
  }),
  Rpc.make('host:dialog:save', {
    payload: hostSaveDialogSchema,
    success: Schema.NullOr(Schema.String),
    error: HostCapabilityError,
  }),
  Rpc.make('host:reveal', { payload: { path: Schema.String }, success: Schema.Void, error: HostCapabilityError }),
  /** Opens a file with its default application; succeeds with the OS error text, empty when it opened. */
  Rpc.make('host:open-path', { payload: { path: Schema.String }, success: Schema.String, error: HostCapabilityError }),
  Rpc.make('host:open-external', { payload: { url: Schema.String }, success: Schema.Void, error: HostCapabilityError }),
  /** Emits the session's browser endpoint once and holds it until the server interrupts the stream. */
  Rpc.make('host:browser:session', {
    payload: hostBrowserSessionSchema,
    success: hostMcpEndpointSchema,
    error: HostCapabilityError,
    stream: true,
  }),
)

/** Served by the server to the desktop shell. */
export const ServerHostRpcGroup = RpcGroup.make(
  StartScan,
  /** Whether a Workspace Task exists; the shell binds a preview tab only to a known Task. */
  Rpc.make('host:task:exists', { payload: { taskId: taskIdSchema }, success: Schema.Boolean }),
  /** The automatic-update-check toggle, a Harness Setting: its current value, then each change. */
  Rpc.make('host:updates:automatic-checks', { success: Schema.Boolean, stream: true }),
  /** The shell owns the updater; the server carries its status on the application lifecycle stream. */
  Rpc.make('host:updates:publish', { payload: { status: updateStatusSchema }, success: Schema.Void }),
  /** Starts the server's graceful shutdown; the shell then waits for the process to exit. */
  Rpc.make('host:shutdown', { success: Schema.Void }),
)

/** The fixed connection paths of the server's loopback endpoint. */
export const SERVER_RPC_PATH = '/rpc'
export const SERVER_CAPABILITIES_PATH = '/capabilities'
/** The first WebSocket subprotocol; the second carries the connection's token. */
export const SERVER_RPC_PROTOCOL = 'watchtower.rpc.v1'

/** What the shell writes to the server's stdin, as one JSON line, when it launches the server. */
export const serverBootstrapSchema = Schema.Struct({
  version: Schema.Literal(1),
  dataDir: Schema.String,
  appPath: Schema.String,
  appVersion: Schema.String,
  documentsDir: Schema.String,
  downloadsDir: Schema.String,
  isPackaged: Schema.Boolean,
  tokens: Schema.Struct({
    app: Schema.String,
    panel: Schema.String,
    beacon: Schema.String,
    host: Schema.String,
  }),
})
export type ServerBootstrap = Schema.Schema.Type<typeof serverBootstrapSchema>

/** Why a server stopped before or while serving; the launcher shows a fixed text per code. */
export const serverFatalCodeSchema = Schema.Literals([
  /** The bootstrap was missing or malformed. */
  'bootstrap-invalid',
  /** Another server owns the data directory (ADR 0023: one ledger writer). */
  'data-dir-locked',
  /** The endpoint or the runtime could not start. */
  'start-failed',
  /** The data layer failed to boot after the endpoint listened. */
  'boot-failed',
])
export type ServerFatalCode = Schema.Schema.Type<typeof serverFatalCodeSchema>

/**
 * The JSON lines the server writes to stdout, its only output there: `Listening` once the endpoint is bound (with fresh
 * tokens when it runs standalone), and `Fatal` before it exits on a failure it cannot recover from.
 */
export const serverProcessLineSchema = Schema.Union([
  Schema.TaggedStruct('Listening', {
    port: Schema.Int,
    tokens: Schema.optional(serverBootstrapSchema.fields.tokens),
  }),
  Schema.TaggedStruct('Fatal', { code: serverFatalCodeSchema }),
])
export type ServerProcessLine = Schema.Schema.Type<typeof serverProcessLineSchema>
