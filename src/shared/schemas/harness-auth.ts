import * as Schema from 'effect/Schema'

import { harnessInstanceIdSchema } from '@/shared/schemas/harness-drivers.js'

/**
 * Sign-in per Harness Instance (ADR 0049). Main runs the flow; the renderer shows the current interaction and
 * answers it. The renderer never receives a secret back: credentials it sends are stored encrypted in main,
 * tokens stay with the Harness. Changes are pushed as `HarnessAuthChanged`.
 */

const flowIdSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))
const label = (max: number) => Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(max))
/** Opened by the renderer, so only https sign-in pages are allowed. */
export const harnessSignInUrlSchema = Schema.String.check(
  Schema.isMaxLength(16_384),
  Schema.makeFilter((value: string) => /^https:\/\//i.test(value) || 'Must be an https URL.'),
)

export const harnessAuthPhaseSchema = Schema.Literals([
  'idle',
  'starting',
  'waiting',
  'verifying',
  'succeeded',
  'failed',
  'cancelled',
])
export type HarnessAuthPhase = typeof harnessAuthPhaseSchema.Type

export const harnessAuthMethodSchema = Schema.Struct({
  id: flowIdSchema,
  label: label(128),
  description: Schema.NullOr(Schema.String.check(Schema.isMaxLength(512))),
  /** The interaction the method leads to. */
  interaction: Schema.Literals(['browser', 'credentials', 'deviceCode']),
})
export type HarnessAuthMethod = typeof harnessAuthMethodSchema.Type

export const harnessAuthCredentialFieldSchema = Schema.Struct({
  name: flowIdSchema,
  label: label(128),
  /** Rendered as a password input; the value is stored encrypted and never shown back. */
  secret: Schema.Boolean,
  placeholder: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
})
export type HarnessAuthCredentialField = typeof harnessAuthCredentialFieldSchema.Type

export const harnessAuthInteractionSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('browser'),
    id: flowIdSchema,
    url: harnessSignInUrlSchema,
    /** The user must accept before the page opens. */
    requiresConsent: Schema.Boolean,
    /** The user may paste the final redirect URL (`harnessAuth:complete`) when the callback cannot reach main. */
    acceptsCallback: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal('credentials'),
    id: flowIdSchema,
    fields: Schema.Array(harnessAuthCredentialFieldSchema).check(Schema.isMaxLength(16)),
  }),
  Schema.Struct({
    type: Schema.Literal('deviceCode'),
    id: flowIdSchema,
    code: label(256),
    url: harnessSignInUrlSchema,
  }),
])
export type HarnessAuthInteraction = typeof harnessAuthInteractionSchema.Type

export const harnessAuthResponseSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal('browser'), action: Schema.Literals(['accept', 'decline']) }),
  Schema.Struct({
    type: Schema.Literal('credentials'),
    values: Schema.Record(flowIdSchema, Schema.String.check(Schema.isMaxLength(16_384))).check(
      Schema.isMaxProperties(16),
    ),
  }),
])
export type HarnessAuthResponse = typeof harnessAuthResponseSchema.Type

export const harnessAuthStateSchema = Schema.Struct({
  instanceId: harnessInstanceIdSchema,
  phase: harnessAuthPhaseSchema,
  /** The running or last flow, null when none ran in this app session. */
  flowId: Schema.NullOr(flowIdSchema),
  methods: Schema.Array(harnessAuthMethodSchema).check(Schema.isMaxLength(16)),
  /** The method of the running or last flow. */
  methodId: Schema.NullOr(flowIdSchema),
  interaction: Schema.NullOr(harnessAuthInteractionSchema),
  /** Whether the instance has a usable sign-in, as last observed. */
  signedIn: Schema.Boolean,
  /** A display label for the signed-in account (e.g. an email), never a token. */
  account: Schema.NullOr(Schema.String.check(Schema.isMaxLength(256))),
  /** Fixed user-facing text for the current phase or failure. */
  message: Schema.NullOr(Schema.String.check(Schema.isMaxLength(512))),
})
export type HarnessAuthState = typeof harnessAuthStateSchema.Type

export const harnessAuthInstanceInputSchema = Schema.Struct({ instanceId: harnessInstanceIdSchema })
export type HarnessAuthInstanceInput = typeof harnessAuthInstanceInputSchema.Type

export const harnessAuthStartInputSchema = Schema.Struct({
  instanceId: harnessInstanceIdSchema,
  /** Omitted: the instance's configured method, else the first listed. */
  methodId: Schema.optionalKey(flowIdSchema),
})
export type HarnessAuthStartInput = typeof harnessAuthStartInputSchema.Type

export const harnessAuthRespondInputSchema = Schema.Struct({
  instanceId: harnessInstanceIdSchema,
  flowId: flowIdSchema,
  interactionId: flowIdSchema,
  response: harnessAuthResponseSchema,
})
export type HarnessAuthRespondInput = typeof harnessAuthRespondInputSchema.Type

export const harnessAuthCompleteInputSchema = Schema.Struct({
  instanceId: harnessInstanceIdSchema,
  flowId: flowIdSchema,
  callbackUrl: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16_384)),
})
export type HarnessAuthCompleteInput = typeof harnessAuthCompleteInputSchema.Type

export const harnessAuthCancelInputSchema = Schema.Struct({
  instanceId: harnessInstanceIdSchema,
  flowId: flowIdSchema,
})
export type HarnessAuthCancelInput = typeof harnessAuthCancelInputSchema.Type

/** The state an instance without a sign-in flow reports. */
export const idleHarnessAuthState = (instanceId: string): HarnessAuthState => ({
  instanceId,
  phase: 'idle',
  flowId: null,
  methods: [],
  methodId: null,
  interaction: null,
  signedIn: false,
  account: null,
  message: null,
})
