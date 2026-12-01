import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import {
  harnessAuthCancelInputSchema,
  harnessAuthCompleteInputSchema,
  harnessAuthInstanceInputSchema,
  harnessAuthRespondInputSchema,
  harnessAuthStartInputSchema,
  harnessAuthStateSchema,
} from '@/shared/schemas/harness-auth.js'

export const harnessAuthRpcMessages = {
  unavailable: 'Sign-in is unavailable.',
  'unknown-instance': 'This provider no longer exists.',
  'not-supported': 'This provider signs in through its own CLI.',
  busy: 'A sign-in for this provider is already running.',
  'unknown-flow': 'This sign-in is no longer running. Start again.',
  'invalid-response': 'The sign-in details are incomplete or invalid.',
  'callback-rejected': 'The pasted address does not belong to this sign-in.',
  'encryption-unavailable': 'Secure storage is unavailable on this system, so the key cannot be saved.',
  'sign-in-failed': 'Sign-in failed. Try again.',
  'logout-failed': 'Signing out failed.',
} as const

export class HarnessAuthRpcError extends Schema.TaggedError<HarnessAuthRpcError>()('HarnessAuthRpcError', {
  code: Schema.Literals([
    'unavailable',
    'unknown-instance',
    'not-supported',
    'busy',
    'unknown-flow',
    'invalid-response',
    'callback-rejected',
    'encryption-unavailable',
    'sign-in-failed',
    'logout-failed',
  ]),
  message: Schema.String,
}) {}

/** Sign-in per Harness Instance (ADR 0049). Changes arrive as the lifecycle `HarnessAuthChanged`. */
export const HarnessAuthRpcGroup = RpcGroup.make(
  Rpc.make('harnessAuth:state', {
    payload: harnessAuthInstanceInputSchema,
    success: harnessAuthStateSchema,
    error: HarnessAuthRpcError,
  }),
  Rpc.make('harnessAuth:start', {
    payload: harnessAuthStartInputSchema,
    success: harnessAuthStateSchema,
    error: HarnessAuthRpcError,
  }),
  /** Answers the current interaction (browser consent or credentials). */
  Rpc.make('harnessAuth:respond', {
    payload: harnessAuthRespondInputSchema,
    success: harnessAuthStateSchema,
    error: HarnessAuthRpcError,
  }),
  /** Finishes a browser flow with the redirect URL the user pasted. */
  Rpc.make('harnessAuth:complete', {
    payload: harnessAuthCompleteInputSchema,
    success: harnessAuthStateSchema,
    error: HarnessAuthRpcError,
  }),
  Rpc.make('harnessAuth:cancel', {
    payload: harnessAuthCancelInputSchema,
    success: harnessAuthStateSchema,
    error: HarnessAuthRpcError,
  }),
  Rpc.make('harnessAuth:logout', {
    payload: harnessAuthInstanceInputSchema,
    success: harnessAuthStateSchema,
    error: HarnessAuthRpcError,
  }),
)
