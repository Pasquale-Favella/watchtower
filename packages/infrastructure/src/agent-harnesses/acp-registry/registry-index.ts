import {
  ACP_REGISTRY_LIMITS,
  type AcpRegistryAgent,
  type AcpRegistryDistribution,
} from '@watchtower/shared/schemas/acp-registry'
import type { AcpDistributionPreference } from '@watchtower/shared/schemas/harness-driver-config'
import { acpRegistryAgentIdSchema } from '@watchtower/shared/schemas/harness-driver-config'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

/** Registry platform keys Watchtower can run. */
export const ACP_PLATFORM_TARGETS = [
  'darwin-aarch64',
  'darwin-x86_64',
  'linux-aarch64',
  'linux-x86_64',
  'windows-aarch64',
  'windows-x86_64',
] as const
export type AcpPlatformTarget = (typeof ACP_PLATFORM_TARGETS)[number]
const isPlatformTarget = Schema.is(Schema.Literals(ACP_PLATFORM_TARGETS))

export function acpPlatformTarget(platform: NodeJS.Platform, arch: string): AcpPlatformTarget | undefined {
  const os = platform === 'darwin' ? 'darwin' : platform === 'linux' ? 'linux' : platform === 'win32' ? 'windows' : null
  const cpu = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : null
  return os && cpu ? `${os}-${cpu}` : undefined
}

/** Targets tried in order. Windows on Arm runs x86_64 builds under emulation when no native build exists. */
export function acpPlatformTargetCandidates(target: AcpPlatformTarget | undefined): readonly AcpPlatformTarget[] {
  if (target === undefined) return []
  return target === 'windows-aarch64' ? ['windows-aarch64', 'windows-x86_64'] : [target]
}

const MAX_TEXT = 1024
const httpsUrl = Schema.String.check(
  Schema.isMaxLength(ACP_REGISTRY_LIMITS.url),
  Schema.makeFilter((value: string) => {
    if (!URL.canParse(value)) return 'Must be an absolute URL.'
    const url = new URL(value)
    return (url.protocol === 'https:' && url.username === '' && url.password === '') || 'Must be an https URL.'
  }),
)
const isHttpsUrl = Schema.is(httpsUrl)

/** Versions become directory names, so they must not contain separators or start with a dot. */
const versionSchema = Schema.String.check(Schema.isMaxLength(128), Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/))
const argumentSchema = Schema.String.check(Schema.isMaxLength(MAX_TEXT))
const argsSchema = Schema.Array(argumentSchema).check(Schema.isMaxLength(64))
const envSchema = Schema.Record(
  Schema.String.check(Schema.isMaxLength(256), Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/)),
  argumentSchema,
)
const EXACT_VERSION = 'v?[0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?'
const NPX_PACKAGE = new RegExp(`^(?:@[^/@\\s]+/[^@\\s]+|[a-z0-9][a-z0-9._-]*)@${EXACT_VERSION}$`, 'i')
const UVX_PACKAGE = new RegExp(`^[a-z0-9][a-z0-9._-]*(?:@|==)${EXACT_VERSION}$`, 'i')

const binaryTargetSchema = Schema.Struct({
  archive: httpsUrl,
  cmd: argumentSchema,
  sha256: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/i))),
  args: Schema.optionalKey(argsSchema),
  env: Schema.optionalKey(envSchema),
})
const packageSchema = (pattern: RegExp) =>
  Schema.Struct({
    package: Schema.String.check(
      Schema.isMaxLength(256),
      Schema.makeFilter((value: string) => pattern.test(value) || 'Packages must pin an exact version.'),
    ),
    args: Schema.optionalKey(argsSchema),
    env: Schema.optionalKey(envSchema),
  })
const npxSchema = packageSchema(NPX_PACKAGE)
const uvxSchema = packageSchema(UVX_PACKAGE)

const rawAgentSchema = Schema.Struct({
  id: acpRegistryAgentIdSchema,
  name: Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(160)),
  version: versionSchema,
  description: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(MAX_TEXT))),
  authors: Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isMaxLength(256))).check(Schema.isMaxLength(16))),
  license: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
  website: Schema.optionalKey(Schema.Unknown),
  repository: Schema.optionalKey(Schema.Unknown),
  icon: Schema.optionalKey(Schema.Unknown),
  distribution: Schema.Struct({
    binary: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    npx: Schema.optionalKey(Schema.Unknown),
    uvx: Schema.optionalKey(Schema.Unknown),
  }),
})

const envelopeSchema = Schema.Struct({ agents: Schema.Array(Schema.Unknown) })
const decodeEnvelope = Schema.decodeUnknownOption(Schema.fromJsonString(envelopeSchema))
const decodeRawAgent = Schema.decodeUnknownOption(rawAgentSchema)
const decodeBinaryTarget = Schema.decodeUnknownOption(binaryTargetSchema)
const decodeNpx = Schema.decodeUnknownOption(npxSchema)
const decodeUvx = Schema.decodeUnknownOption(uvxSchema)

export type AcpBinaryTarget = typeof binaryTargetSchema.Type
export type AcpPackageDistribution = typeof npxSchema.Type

/** One decoded registry agent. Links that are not https are null; distributions that fail validation are absent. */
export interface AcpRegistryIndexAgent {
  readonly id: string
  readonly name: string
  readonly version: string
  readonly description: string
  readonly authors: readonly string[]
  readonly license: string | null
  readonly website: string | null
  readonly repository: string | null
  readonly icon: string | null
  readonly binary: Partial<Readonly<Record<AcpPlatformTarget, AcpBinaryTarget>>>
  readonly npx: AcpPackageDistribution | undefined
  readonly uvx: AcpPackageDistribution | undefined
}

export interface AcpRegistryIndex {
  readonly agents: readonly AcpRegistryIndexAgent[]
  /** Entries that failed validation and were skipped. */
  readonly discarded: number
}

const link = (value: unknown): string | null => (isHttpsUrl(value) ? value : null)

function normalizeAgent(candidate: unknown): AcpRegistryIndexAgent | undefined {
  const raw = Option.getOrUndefined(decodeRawAgent(candidate))
  if (!raw) return undefined
  const binary: Partial<Record<AcpPlatformTarget, AcpBinaryTarget>> = {}
  for (const [key, value] of Object.entries(raw.distribution.binary ?? {})) {
    if (!isPlatformTarget(key)) continue
    const target = Option.getOrUndefined(decodeBinaryTarget(value))
    if (target) binary[key] = target
  }
  return {
    id: raw.id,
    name: raw.name,
    version: raw.version,
    description: raw.description ?? '',
    authors: raw.authors ?? [],
    license: raw.license ?? null,
    website: link(raw.website),
    repository: link(raw.repository),
    icon: link(raw.icon),
    binary,
    npx: raw.distribution.npx === undefined ? undefined : Option.getOrUndefined(decodeNpx(raw.distribution.npx)),
    uvx: raw.distribution.uvx === undefined ? undefined : Option.getOrUndefined(decodeUvx(raw.distribution.uvx)),
  }
}

/** Lenient decode: the envelope must be valid JSON with an `agents` array; each agent is decoded on its own and
 *  invalid ones are skipped. Only the first `ACP_REGISTRY_LIMITS.maxAgents` entries are read. */
export function decodeAcpRegistryIndex(text: string): AcpRegistryIndex | undefined {
  const envelope = Option.getOrUndefined(decodeEnvelope(text))
  if (!envelope) return undefined
  const entries = envelope.agents.slice(0, ACP_REGISTRY_LIMITS.maxAgents)
  const seen = new Set<string>()
  const agents: AcpRegistryIndexAgent[] = []
  for (const entry of entries) {
    const agent = normalizeAgent(entry)
    if (!agent || seen.has(agent.id)) continue
    seen.add(agent.id)
    agents.push(agent)
  }
  return { agents, discarded: entries.length - agents.length }
}

export interface AcpSelectedDistribution {
  readonly kind: AcpRegistryDistribution
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  /** Binary only: the registry target key that matched and its entry. */
  readonly binary?: { readonly target: AcpPlatformTarget; readonly entry: AcpBinaryTarget }
  /** npx and uvx only: the exact package spec. */
  readonly packageSpec?: string
}

/** Picks the distribution to install. `auto` tries binary, then npx, then uvx, skipping a package distribution
 *  whose runner is not available. An explicit preference is returned even when its runner is missing, so the
 *  caller can say why it cannot run. */
export function selectAcpDistribution(
  agent: AcpRegistryIndexAgent,
  preference: AcpDistributionPreference,
  target: AcpPlatformTarget | undefined,
  runnerAvailable: (kind: 'npx' | 'uvx') => boolean = () => true,
): AcpSelectedDistribution | undefined {
  const order: readonly AcpRegistryDistribution[] = preference === 'auto' ? ['binary', 'npx', 'uvx'] : [preference]
  for (const kind of order) {
    if (kind === 'binary') {
      for (const candidate of acpPlatformTargetCandidates(target)) {
        const entry = agent.binary[candidate]
        if (entry) return { kind, args: entry.args ?? [], env: entry.env ?? {}, binary: { target: candidate, entry } }
      }
      continue
    }
    const distribution = agent[kind]
    if (!distribution) continue
    if (preference === 'auto' && !runnerAvailable(kind)) continue
    return { kind, args: distribution.args ?? [], env: distribution.env ?? {}, packageSpec: distribution.package }
  }
  return undefined
}

/** Lower is better; undefined does not match. An empty query matches every agent equally. */
export function acpSearchRank(agent: AcpRegistryIndexAgent, query: string): number | undefined {
  const normalized = query.trim().toLowerCase()
  if (normalized === '') return 100
  const id = agent.id.toLowerCase()
  const name = agent.name.toLowerCase()
  const authors = agent.authors.join(' ').toLowerCase()
  const description = agent.description.toLowerCase()
  const terms = normalized.split(/\s+/)
  if (id === normalized || name === normalized) return 0
  if (id.startsWith(normalized) || name.startsWith(normalized)) return 10
  const identityTokens = `${id} ${name}`.split(/[^a-z0-9]+/).filter(Boolean)
  if (terms.every(term => identityTokens.some(token => token.startsWith(term)))) return 20
  if (terms.every(term => id.includes(term) || name.includes(term))) return 30
  if (terms.every(term => authors.includes(term))) return 40
  const haystack = `${id} ${name} ${authors} ${description}`
  if (terms.every(term => haystack.includes(term))) return 50
  return undefined
}

const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0)

export function toAcpRegistryAgent(
  agent: AcpRegistryIndexAgent,
  distribution: AcpSelectedDistribution,
): AcpRegistryAgent {
  return {
    id: agent.id,
    name: agent.name,
    version: agent.version,
    description: agent.description,
    authors: agent.authors,
    license: agent.license,
    website: agent.website,
    repository: agent.repository,
    icon: agent.icon,
    distribution: distribution.kind,
    integrity: distribution.binary?.entry.sha256 === undefined ? 'https-only' : 'sha256',
  }
}

/** Ranks the agents that can run here, best match first, then by name and id. */
export function searchAcpRegistry(
  index: AcpRegistryIndex,
  query: string,
  limit: number,
  target: AcpPlatformTarget | undefined,
  runnerAvailable: (kind: 'npx' | 'uvx') => boolean,
): readonly AcpRegistryAgent[] {
  const ranked: { agent: AcpRegistryIndexAgent; distribution: AcpSelectedDistribution; rank: number }[] = []
  for (const agent of index.agents) {
    const rank = acpSearchRank(agent, query)
    if (rank === undefined) continue
    const distribution = selectAcpDistribution(agent, 'auto', target, runnerAvailable)
    if (!distribution) continue
    ranked.push({ agent, distribution, rank })
  }
  ranked.sort(
    (left, right) =>
      left.rank - right.rank ||
      compareText(left.agent.name.toLowerCase(), right.agent.name.toLowerCase()) ||
      compareText(left.agent.id, right.agent.id),
  )
  return ranked.slice(0, limit).map(({ agent, distribution }) => toAcpRegistryAgent(agent, distribution))
}

/** Splits an archive command into safe relative segments: no absolute path, drive letter, `.` or `..`. */
export function safeRelativeSegments(value: string): readonly string[] | undefined {
  const normalized = value.trim().replaceAll('\\', '/').replace(/^\.\//, '')
  const segments = normalized.split('/').filter(segment => segment.length > 0)
  if (
    segments.length === 0 ||
    normalized.startsWith('/') ||
    /^[a-zA-Z]:/.test(normalized) ||
    segments.some(segment => segment === '.' || segment === '..')
  )
    return undefined
  return segments
}

/** True when every entry of an archive listing is a safe relative path. */
export function isSafeArchiveListing(listing: string): boolean {
  return listing
    .split(/\r?\n/)
    .map(entry => entry.trim())
    .filter(entry => entry.length > 0)
    .every(entry => entry === '.' || safeRelativeSegments(entry) !== undefined)
}

const ZIPINFO_ENTRY = /^(\S+)\s+\d+\.\d+\s+\S+\s+\d+\s/

/**
 * True when a verbose archive listing (`tar -tv`, or `unzip -Z` for zipinfo) has exactly `entries` entries and
 * every one is a regular file or a directory. Symbolic links (`l`), hard links (`h`) and special files are refused,
 * as is a listing whose entry count differs from the plain listing.
 */
export function isRegularArchiveListing(verbose: string, format: 'tar' | 'zipinfo', entries: number): boolean {
  const lines = verbose.split(/\r?\n/).filter(line => line.trim().length > 0)
  const modes =
    format === 'tar'
      ? lines.map(line => line.trimStart())
      : lines.flatMap(line => {
          const match = ZIPINFO_ENTRY.exec(line)
          return match?.[1] ? [match[1]] : []
        })
  return modes.length === entries && modes.every(mode => mode.startsWith('-') || mode.startsWith('d'))
}

export type AcpArchiveKind = 'raw' | 'tar-gz' | 'tar-bz2' | 'zip'

export function acpArchiveKind(url: string): AcpArchiveKind {
  const pathname = new URL(url).pathname.toLowerCase()
  if (pathname.endsWith('.tar.gz') || pathname.endsWith('.tgz')) return 'tar-gz'
  if (pathname.endsWith('.tar.bz2') || pathname.endsWith('.tbz2')) return 'tar-bz2'
  if (pathname.endsWith('.zip')) return 'zip'
  return 'raw'
}

/** Name and exact version of an npx spec (`name@1.2.3`, `@scope/name@1.2.3`) or a uvx spec (`name==1.2.3`). */
export function parsePackageSpec(
  spec: string,
  kind: 'npx' | 'uvx',
): { readonly name: string; readonly version: string } {
  const equals = kind === 'uvx' ? spec.lastIndexOf('==') : -1
  const separator = equals >= 0 ? equals : spec.lastIndexOf('@')
  const width = equals >= 0 ? 2 : 1
  return { name: spec.slice(0, separator), version: spec.slice(separator + width).replace(/^v/i, '') }
}
