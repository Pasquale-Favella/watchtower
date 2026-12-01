import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { forgeKindSchema } from '@/shared/schemas/forges.js'
import {
  sourceControlSettingsMutationSchema,
  sourceControlSettingsViewSchema,
} from '@/shared/schemas/source-control-settings.js'

/** GitHub CLI state: absent, installed but signed out, or signed in. */
export const githubCliStateSchema = Schema.Literals(['ready', 'unauthenticated', 'unavailable'])
export type GitHubCliState = Schema.Schema.Type<typeof githubCliStateSchema>

/**
 * A forge's command-line tool on this computer. `installed` means it runs but its sign-in cannot be read without the
 * network; `not-required` means the forge is reached with a token alone.
 */
export const forgeCliStateSchema = Schema.Literals([
  'ready',
  'unauthenticated',
  'installed',
  'unavailable',
  'not-required',
])
export type ForgeCliState = Schema.Schema.Type<typeof forgeCliStateSchema>

export const forgeDiscoverySchema = Schema.Struct({
  kind: forgeKindSchema,
  cli: forgeCliStateSchema,
  version: Schema.NullOr(Schema.String),
  /** The signed-in account. It is shown only on request and never logged. */
  account: Schema.NullOr(Schema.String),
})
export type ForgeDiscovery = Schema.Schema.Type<typeof forgeDiscoverySchema>

/** What this computer offers for source control. Read-only: nothing is installed, signed in or changed. */
export const sourceControlDiscoverySchema = Schema.Struct({
  git: Schema.Struct({ available: Schema.Boolean, version: Schema.NullOr(Schema.String) }),
  github: Schema.Struct({
    cli: githubCliStateSchema,
    /** The gh CLI version when it runs, whether or not it is signed in. */
    version: Schema.NullOr(Schema.String),
    /** The signed-in account name. It is shown only on request and never logged. */
    account: Schema.NullOr(Schema.String),
  }),
  /** One entry per forge, in `FORGE_KINDS` order. */
  forges: Schema.Array(forgeDiscoverySchema),
})
export type SourceControlDiscovery = Schema.Schema.Type<typeof sourceControlDiscoverySchema>

export class SourceControlRpcError extends Schema.TaggedError<SourceControlRpcError>()('SourceControlRpcError', {
  code: Schema.Literals(['unavailable']),
  message: Schema.Literals(['Source control discovery is unavailable.']),
}) {}

export const sourceControlSettingsRpcMessages = {
  'invalid-request': 'The source control settings change is invalid.',
  'encryption-unavailable': 'Secure storage is unavailable on this system, so tokens cannot be saved.',
  'persist-failed': 'Source control settings could not be saved.',
  'built-in-host': 'This host is built in. Turn it off instead of removing it.',
  'unknown-host': 'This host is no longer configured.',
  unavailable: 'Source control settings are unavailable.',
} as const

export class SourceControlSettingsRpcError extends Schema.TaggedError<SourceControlSettingsRpcError>()(
  'SourceControlSettingsRpcError',
  {
    code: Schema.Literals([
      'invalid-request',
      'encryption-unavailable',
      'persist-failed',
      'built-in-host',
      'unknown-host',
      'unavailable',
    ]),
    message: Schema.String,
  },
) {}

export const SourceControlRpcGroup = RpcGroup.make(
  Rpc.make('sourceControl:discover', {
    payload: Schema.Struct({}),
    success: sourceControlDiscoverySchema,
    error: SourceControlRpcError,
  }),
  Rpc.make('sourceControl:settings', {
    success: sourceControlSettingsViewSchema,
    error: SourceControlSettingsRpcError,
  }),
  Rpc.make('sourceControl:updateSettings', {
    payload: sourceControlSettingsMutationSchema,
    success: sourceControlSettingsViewSchema,
    error: SourceControlSettingsRpcError,
  }),
)
