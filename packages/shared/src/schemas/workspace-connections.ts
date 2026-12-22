import * as Schema from 'effect/Schema'

import {
  agentAccessModeSchema,
  agentAccountSchema,
  agentConfigOptionSchema,
  agentModelChoiceSchema,
  MAX_AGENT_CATALOG_CHOICES,
} from './execution.js'

/**
 * Renderer-safe: launch commands, arguments, environment and credential references are left out on
 * purpose.
 */
export const workspaceConnectionSchema = Schema.Struct({
  connectionId: Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(128)),
  label: Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(256)),
  harnessKind: Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(128)),
  instanceId: Schema.optional(Schema.String),
  driver: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
  driverId: Schema.Literals(['acp', 'codex-app-server', 'claude-agent-sdk']),
  provenance: Schema.Literals(['path', 'bundled', 'native-discovery']),
  availability: Schema.Literal('available'),
  capabilities: Schema.Literal('unknown'),
})

export const workspaceConnectionListSchema = Schema.Struct({
  items: Schema.Array(workspaceConnectionSchema).check(Schema.isMaxLength(256)),
})

const capabilityEvidenceSchema = Schema.Struct({
  source: Schema.Literals(['protocol', 'driver', 'configuration', 'probe', 'unknown']),
  detail: Schema.optional(Schema.String),
})
const capabilitySchema = Schema.Struct({
  support: Schema.Literals(['supported', 'unsupported', 'unknown']),
  restrictions: Schema.Array(Schema.String).check(Schema.isMaxLength(32)),
  evidence: Schema.Array(capabilityEvidenceSchema).check(Schema.isMaxLength(16)),
})
const choiceFactsSchema = Schema.Struct({
  state: Schema.Literals(['unknown', 'session-scoped', 'connection-scoped']),
  items: Schema.Array(agentModelChoiceSchema).check(Schema.isMaxLength(MAX_AGENT_CATALOG_CHOICES)),
})

/**
 * Never opens a native session for a Run. A driver may probe with a disposable one; choices it
 * cannot list stay session-scoped.
 */
export const workspaceConnectionInspectionSchema = Schema.Struct({
  connectionId: workspaceConnectionSchema.fields.connectionId,
  driverId: workspaceConnectionSchema.fields.driverId,
  protocol: Schema.Struct({
    state: Schema.Literals(['initialized', 'not-established']),
    version: Schema.optional(Schema.String),
  }),
  /** `unknown` for most agents, which cannot report a sign-in. */
  authentication: Schema.Literals(['unknown', 'authenticated', 'unauthenticated']),
  account: Schema.optional(agentAccountSchema),
  /** Phrased for the user, such as how to sign in. */
  statusMessage: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
  /** Modes enforced natively; absent means only approval-required is known. */
  accessModes: Schema.optional(Schema.Array(agentAccessModeSchema)),
  capabilities: Schema.Struct({
    openSession: capabilitySchema,
    loadSession: capabilitySchema,
    submit: capabilitySchema,
    interrupt: capabilitySchema,
    steer: capabilitySchema,
    respond: capabilitySchema,
    reconcile: capabilitySchema,
    models: choiceFactsSchema,
    modes: choiceFactsSchema,
    configOptions: Schema.optional(Schema.Array(agentConfigOptionSchema)),
    promptContent: Schema.optional(Schema.Struct({ images: Schema.Boolean, files: Schema.Boolean })),
  }),
})

export type WorkspaceConnection = Schema.Schema.Type<typeof workspaceConnectionSchema>
export type WorkspaceConnectionList = Schema.Schema.Type<typeof workspaceConnectionListSchema>
export type WorkspaceConnectionInspection = Schema.Schema.Type<typeof workspaceConnectionInspectionSchema>
