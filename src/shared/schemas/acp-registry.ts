import * as Schema from 'effect/Schema'

import { acpRegistryAgentIdSchema } from '@/shared/schemas/harness-driver-config.js'

export { acpRegistryAgentIdSchema } from '@/shared/schemas/harness-driver-config.js'

/**
 * ACP Registry (ADR 0049): the public index of Agent Client Protocol agents an `acp-registry` Harness Instance
 * can run. Main fetches the index only on an explicit search (HTTPS only, cached for
 * `ACP_REGISTRY_LIMITS.cacheTtlMs`, size and agent caps) and downloads an agent only on an explicit prepare.
 * Renderer-safe: every URL is validated in main (https only) before it is returned.
 */

export const ACP_REGISTRY_LIMITS = {
  /** Most agents decoded from the index; the rest are ignored. */
  maxAgents: 512,
  /** Largest index document main accepts. */
  maxIndexBytes: 4 * 1024 * 1024,
  /** How long a fetched index is reused before the next search fetches it again. */
  cacheTtlMs: 5 * 60 * 1000,
  queryLength: 120,
  url: 2048,
} as const

const text = (max: number) => Schema.String.check(Schema.isMaxLength(max))
const nonEmpty = (max: number) =>
  Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(max))
/** An https URL main checked; anything else is returned as null. */
export const acpRegistryUrlSchema = Schema.String.check(
  Schema.isMaxLength(ACP_REGISTRY_LIMITS.url),
  Schema.makeFilter((value: string) => /^https:\/\//i.test(value) || 'Must be an https URL.'),
)

/** How the agent is installed: a downloaded archive, or a package run through npx or uvx. */
export const acpRegistryDistributionSchema = Schema.Literals(['binary', 'npx', 'uvx'])
export type AcpRegistryDistribution = typeof acpRegistryDistributionSchema.Type

/** `sha256`: the registry declares a digest and the download is checked against it. `https-only`: no digest is
 *  declared, so only the transport protects the download (shown to the user as weaker). */
export const acpRegistryIntegritySchema = Schema.Literals(['sha256', 'https-only'])
export type AcpRegistryIntegrity = typeof acpRegistryIntegritySchema.Type

export const acpRegistrySearchInputSchema = Schema.Struct({
  /** Matched against id, name and description; empty lists every agent. */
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
  /** The distribution Watchtower would use on this platform (binary first, then npx, then uvx). */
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
  /** Omitted: the agent's preferred distribution for this platform. */
  distribution: Schema.optionalKey(acpRegistryDistributionSchema),
})
export type AcpRegistryPrepareInput = typeof acpRegistryPrepareInputSchema.Type

/** The agent is downloaded or installed into Watchtower's managed prefix and ready to run. */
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
