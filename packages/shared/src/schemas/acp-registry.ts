import * as Schema from 'effect/Schema'

import { acpRegistryAgentIdSchema } from './harness-driver-config.js'

export { acpRegistryAgentIdSchema } from './harness-driver-config.js'

/**
 * Main fetches the index only on an explicit search and downloads an agent only on an explicit
 * prepare, https only (ADR 0049).
 */

export const ACP_REGISTRY_LIMITS = {
  /** Agents past this count are ignored. */
  maxAgents: 512,
  maxIndexBytes: 4 * 1024 * 1024,
  cacheTtlMs: 5 * 60 * 1000,
  queryLength: 120,
  url: 2048,
} as const

const text = (max: number) => Schema.String.check(Schema.isMaxLength(max))
const nonEmpty = (max: number) =>
  Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(max))
/** Main returns any other URL as null. */
export const acpRegistryUrlSchema = Schema.String.check(
  Schema.isMaxLength(ACP_REGISTRY_LIMITS.url),
  Schema.makeFilter((value: string) => /^https:\/\//i.test(value) || 'Must be an https URL.'),
)

export const acpRegistryDistributionSchema = Schema.Literals(['binary', 'npx', 'uvx'])
export type AcpRegistryDistribution = typeof acpRegistryDistributionSchema.Type

/**
 * `https-only`: the registry declares no digest, so only the transport protects the download. Shown
 * to the user as weaker.
 */
export const acpRegistryIntegritySchema = Schema.Literals(['sha256', 'https-only'])
export type AcpRegistryIntegrity = typeof acpRegistryIntegritySchema.Type

export const acpRegistrySearchInputSchema = Schema.Struct({
  /** Empty lists every agent. */
  query: text(ACP_REGISTRY_LIMITS.queryLength),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: ACP_REGISTRY_LIMITS.maxAgents }))),
})
export type AcpRegistrySearchInput = typeof acpRegistrySearchInputSchema.Type

export const acpRegistryAgentSchema = Schema.Struct({
  id: acpRegistryAgentIdSchema,
  name: nonEmpty(160),
  version: nonEmpty(128),
  description: text(1024),
  authors: Schema.Array(text(256)).check(Schema.isMaxLength(16)),
  license: Schema.NullOr(text(128)),
  website: Schema.NullOr(acpRegistryUrlSchema),
  repository: Schema.NullOr(acpRegistryUrlSchema),
  icon: Schema.NullOr(acpRegistryUrlSchema),
  /** What this platform would use: binary first, then npx, then uvx. */
  distribution: acpRegistryDistributionSchema,
  integrity: acpRegistryIntegritySchema,
})
export type AcpRegistryAgent = typeof acpRegistryAgentSchema.Type

export const acpRegistrySearchResultSchema = Schema.Struct({
  agents: Schema.Array(acpRegistryAgentSchema).check(Schema.isMaxLength(ACP_REGISTRY_LIMITS.maxAgents)),
})
export type AcpRegistrySearchResult = typeof acpRegistrySearchResultSchema.Type

export const acpRegistryPrepareInputSchema = Schema.Struct({
  agentId: acpRegistryAgentIdSchema,
  /** Omitted means the agent's preferred distribution for this platform. */
  distribution: Schema.optionalKey(acpRegistryDistributionSchema),
})
export type AcpRegistryPrepareInput = typeof acpRegistryPrepareInputSchema.Type

export const acpRegistryPreparedAgentSchema = Schema.Struct({
  agentId: acpRegistryAgentIdSchema,
  version: nonEmpty(128),
  distribution: acpRegistryDistributionSchema,
  integrity: acpRegistryIntegritySchema,
  prepared: Schema.Literal(true),
})
export type AcpRegistryPreparedAgent = typeof acpRegistryPreparedAgentSchema.Type

export const acpRegistryUninstallInputSchema = Schema.Struct({ agentId: acpRegistryAgentIdSchema })
export type AcpRegistryUninstallInput = typeof acpRegistryUninstallInputSchema.Type

export const acpRegistryUninstallResultSchema = Schema.Struct({
  agentId: acpRegistryAgentIdSchema,
  /** False when nothing was installed. */
  removed: Schema.Boolean,
})
export type AcpRegistryUninstallResult = typeof acpRegistryUninstallResultSchema.Type
