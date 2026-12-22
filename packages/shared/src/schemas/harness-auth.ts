import * as Schema from 'effect/Schema'

import { harnessInstanceIdSchema } from './harness-drivers.js'

/**
 * The renderer never receives a secret back: credentials are encrypted in main and tokens stay with
 * the Harness (ADR 0049).
 */

const flowIdSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))
const label = (max: number) => Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(max))
/** The renderer opens it, so only https is allowed. */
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
  interaction: Schema.Literals(['browser', 'credentials', 'deviceCode']),
})
export type HarnessAuthMethod = typeof harnessAuthMethodSchema.Type

export const harnessAuthCredentialFieldSchema = Schema.Struct({
  name: flowIdSchema,
  label: label(128),
  /** Stored encrypted and never shown back. */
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
    /** The user may paste the final redirect URL when the callback cannot reach main. */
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
  /** Null when no flow ran in this app session. */
  flowId: Schema.NullOr(flowIdSchema),
  methods: Schema.Array(harnessAuthMethodSchema).check(Schema.isMaxLength(16)),
  methodId: Schema.NullOr(flowIdSchema),
  interaction: Schema.NullOr(harnessAuthInteractionSchema),
  /**
   * The account may have changed and the agent was not asked again yet. Whether it is signed in comes only from the
   * connection inspection, the source the picker reads too.
   */
  accountPending: Schema.Boolean,
  /** Fixed user-facing text. */
  message: Schema.NullOr(Schema.String.check(Schema.isMaxLength(512))),
})
export type HarnessAuthState = typeof harnessAuthStateSchema.Type

export const harnessAuthInstanceInputSchema = Schema.Struct({ instanceId: harnessInstanceIdSchema })
export type HarnessAuthInstanceInput = typeof harnessAuthInstanceInputSchema.Type

export const harnessAuthStartInputSchema = Schema.Struct({
  instanceId: harnessInstanceIdSchema,
  /** Omitted means the instance's configured method, else the first listed. */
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

export const idleHarnessAuthState = (instanceId: string): HarnessAuthState => ({
  instanceId,
  phase: 'idle',
  flowId: null,
  methods: [],
  methodId: null,
  interaction: null,
  accountPending: false,
  message: null,
})
