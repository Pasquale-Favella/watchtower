import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { harnessSettingsPatchSchema, harnessSettingsViewSchema } from '@/shared/schemas/harness-settings.js'

export const harnessSettingsRpcMessages = {
  'invalid-request': 'The Harness settings change is invalid.',
  'encryption-unavailable': 'Secure storage is unavailable on this system, so sensitive variables cannot be saved.',
  'missing-secret': 'A sensitive variable has no stored value. Enter its value again.',
  'persist-failed': 'Harness settings could not be saved.',
  unavailable: 'Harness settings are unavailable.',
} as const

export class HarnessSettingsRpcError extends Schema.TaggedError<HarnessSettingsRpcError>()('HarnessSettingsRpcError', {
  code: Schema.Literals([
    'invalid-request',
    'encryption-unavailable',
    'missing-secret',
    'persist-failed',
    'unavailable',
  ]),
  message: Schema.String,
}) {}

export const HarnessSettingsRpcGroup = RpcGroup.make(
  Rpc.make('harnessSettings:get', {
    success: harnessSettingsViewSchema,
    error: HarnessSettingsRpcError,
  }),
  Rpc.make('harnessSettings:update', {
    payload: harnessSettingsPatchSchema,
    success: harnessSettingsViewSchema,
    error: HarnessSettingsRpcError,
  }),
  /** Re-detect and re-probe every Harness (S1 also busts the connection catalog cache). */
  Rpc.make('harnessSettings:refresh', {
    success: Schema.Void,
    error: HarnessSettingsRpcError,
  }),
)
