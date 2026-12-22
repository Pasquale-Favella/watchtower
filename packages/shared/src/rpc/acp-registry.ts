import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import {
  acpRegistryPreparedAgentSchema,
  acpRegistryPrepareInputSchema,
  acpRegistrySearchInputSchema,
  acpRegistrySearchResultSchema,
  acpRegistryUninstallInputSchema,
  acpRegistryUninstallResultSchema,
} from '../schemas/acp-registry.js'

export const acpRegistryRpcMessages = {
  unavailable: 'The ACP Registry is unavailable.',
  'invalid-request': 'The ACP Registry request is invalid.',
  'fetch-failed': 'The ACP Registry could not be reached. Check your connection and try again.',
  'invalid-index': 'The ACP Registry returned an index Watchtower cannot read.',
  'not-found': 'This agent is not in the ACP Registry.',
  'unsupported-distribution': 'This agent has no distribution Watchtower can install on this system.',
  'integrity-failed': 'The downloaded agent did not match its published checksum and was discarded.',
  'install-failed': 'The agent could not be installed.',
  busy: 'This agent is already being installed.',
  'uninstall-failed': 'The agent could not be removed.',
  'in-use': 'A provider still uses this agent. Remove that provider first.',
} as const

export class AcpRegistryRpcError extends Schema.TaggedError<AcpRegistryRpcError>()('AcpRegistryRpcError', {
  code: Schema.Literals([
    'unavailable',
    'invalid-request',
    'fetch-failed',
    'invalid-index',
    'not-found',
    'unsupported-distribution',
    'integrity-failed',
    'install-failed',
    'busy',
    'uninstall-failed',
    'in-use',
  ]),
  message: Schema.String,
}) {}

export const AcpRegistryRpcGroup = RpcGroup.make(
  /** Refetches the index when the cache is older than five minutes. */
  Rpc.make('acpRegistry:search', {
    payload: acpRegistrySearchInputSchema,
    success: acpRegistrySearchResultSchema,
    error: AcpRegistryRpcError,
  }),
  Rpc.make('acpRegistry:prepare', {
    payload: acpRegistryPrepareInputSchema,
    success: acpRegistryPreparedAgentSchema,
    error: AcpRegistryRpcError,
  }),
  /** Refuses with `in-use` while a Harness Instance still uses the agent. */
  Rpc.make('acpRegistry:uninstall', {
    payload: acpRegistryUninstallInputSchema,
    success: acpRegistryUninstallResultSchema,
    error: AcpRegistryRpcError,
  }),
)
