import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import {
  harnessInstallCancelInputSchema,
  harnessInstallDriverInputSchema,
  harnessInstallStateSchema,
} from '@/shared/schemas/harness-install.js'

export const harnessInstallRpcMessages = {
  unavailable: 'Managed installs are unavailable.',
  'not-installable': 'This provider has no runtime Watchtower can install.',
  busy: 'An install for this provider is already running.',
  'manifest-failed': 'The runtime manifest could not be read. Try again later.',
  'download-failed': 'The runtime download failed. Check your connection and try again.',
  'verification-failed': 'The downloaded runtime failed verification and was discarded.',
  'unknown-operation': 'This install is no longer running.',
  'remove-failed': 'The runtime could not be removed.',
} as const

export class HarnessInstallRpcError extends Schema.TaggedError<HarnessInstallRpcError>()('HarnessInstallRpcError', {
  code: Schema.Literals([
    'unavailable',
    'not-installable',
    'busy',
    'manifest-failed',
    'download-failed',
    'verification-failed',
    'unknown-operation',
    'remove-failed',
  ]),
  message: Schema.String,
}) {}

/** Managed Runtime install per driver (ADR 0049). Progress arrives as the lifecycle `HarnessInstallChanged`. */
export const HarnessInstallRpcGroup = RpcGroup.make(
  Rpc.make('harnessInstall:state', {
    payload: harnessInstallDriverInputSchema,
    success: harnessInstallStateSchema,
    error: HarnessInstallRpcError,
  }),
  /** Starts a download, extract and verify run and returns at once with the new operation id. */
  Rpc.make('harnessInstall:start', {
    payload: harnessInstallDriverInputSchema,
    success: harnessInstallStateSchema,
    error: HarnessInstallRpcError,
  }),
  Rpc.make('harnessInstall:cancel', {
    payload: harnessInstallCancelInputSchema,
    success: harnessInstallStateSchema,
    error: HarnessInstallRpcError,
  }),
  Rpc.make('harnessInstall:remove', {
    payload: harnessInstallDriverInputSchema,
    success: harnessInstallStateSchema,
    error: HarnessInstallRpcError,
  }),
)
