import * as Schema from 'effect/Schema'

/** The services that host pull requests: not a telemetry Provider and not a Harness (ADR 0050). */
export const FORGE_KINDS = ['github', 'gitlab', 'bitbucket', 'azure-devops', 'forgejo'] as const
export const forgeKindSchema = Schema.Literals(FORGE_KINDS)
export type ForgeKind = Schema.Schema.Type<typeof forgeKindSchema>

export type ForgePullRequestAction = 'close' | 'reopen' | 'ready' | 'draft' | 'merge' | 'update-branch'
export type ForgeMergeMethod = 'merge' | 'squash' | 'rebase'

/** The panel offers only these; main refuses the rest. */
export interface ForgeCapabilities {
  readonly checks: boolean
  readonly threads: boolean
  readonly resolveThreads: boolean
  readonly replyToThreads: boolean
  readonly approve: boolean
  readonly requestChanges: boolean
  readonly inlineReviewComments: boolean
  readonly labels: boolean
  readonly reviewers: boolean
  readonly actions: ReadonlySet<ForgePullRequestAction>
  readonly mergeMethods: ReadonlySet<ForgeMergeMethod>
}

export interface ForgeDefinition {
  readonly kind: ForgeKind
  readonly label: string
  /** Null for a forge that is only self-hosted. */
  readonly publicHost: string | null
  readonly terminology: { readonly singular: string; readonly plural: string; readonly short: string }
  /** Its login is used when no token is saved; null when only a token works. */
  readonly cli: { readonly executable: string; readonly label: string; readonly loginCommand: string } | null
  /** Read as a fallback when no token is saved. */
  readonly tokenEnvironmentVariables: readonly string[]
  readonly tokenLabel: string
  readonly tokenHelp: string
  readonly newTokenUrl: (host: string) => string | null
  /** Whether an instance on another hostname can be added. */
  readonly selfHosted: boolean
  /** Bitbucket API tokens are used with an account email. */
  readonly usesEmail: boolean
  readonly capabilities: ForgeCapabilities
}

const allActions = new Set<ForgePullRequestAction>(['close', 'reopen', 'ready', 'draft', 'merge', 'update-branch'])
const allMerges = new Set<ForgeMergeMethod>(['merge', 'squash', 'rebase'])

export const FORGE_DEFINITIONS: Readonly<Record<ForgeKind, ForgeDefinition>> = {
  github: {
    kind: 'github',
    label: 'GitHub',
    publicHost: 'github.com',
    terminology: { singular: 'pull request', plural: 'pull requests', short: 'PR' },
    cli: { executable: 'gh', label: 'GitHub CLI', loginCommand: 'gh auth login' },
    tokenEnvironmentVariables: ['GH_TOKEN', 'GITHUB_TOKEN'],
    tokenLabel: 'Personal access token',
    tokenHelp: 'Needs read and write access to pull requests and contents. It overrides GH_TOKEN and the gh login.',
    newTokenUrl: host => `https://${host}/settings/personal-access-tokens/new`,
    selfHosted: true,
    usesEmail: false,
    capabilities: {
      checks: true,
      threads: true,
      resolveThreads: true,
      replyToThreads: true,
      approve: true,
      requestChanges: true,
      inlineReviewComments: true,
      labels: true,
      reviewers: true,
      actions: allActions,
      mergeMethods: allMerges,
    },
  },
  gitlab: {
    kind: 'gitlab',
    label: 'GitLab',
    publicHost: 'gitlab.com',
    terminology: { singular: 'merge request', plural: 'merge requests', short: 'MR' },
    cli: { executable: 'glab', label: 'GitLab CLI', loginCommand: 'glab auth login' },
    tokenEnvironmentVariables: ['GITLAB_TOKEN', 'GITLAB_ACCESS_TOKEN'],
    tokenLabel: 'Personal access token',
    tokenHelp: 'Needs the api scope. It overrides GITLAB_TOKEN and the glab login.',
    newTokenUrl: host => `https://${host}/-/user_settings/personal_access_tokens`,
    selfHosted: true,
    usesEmail: false,
    capabilities: {
      checks: true,
      threads: true,
      resolveThreads: true,
      replyToThreads: true,
      approve: true,
      requestChanges: false,
      inlineReviewComments: true,
      labels: true,
      reviewers: true,
      actions: new Set(['close', 'reopen', 'ready', 'draft', 'merge', 'update-branch']),
      mergeMethods: new Set(['merge', 'squash']),
    },
  },
  bitbucket: {
    kind: 'bitbucket',
    label: 'Bitbucket',
    publicHost: 'bitbucket.org',
    terminology: { singular: 'pull request', plural: 'pull requests', short: 'PR' },
    cli: null,
    tokenEnvironmentVariables: ['BITBUCKET_TOKEN'],
    tokenLabel: 'Access or API token',
    tokenHelp:
      'An access token scoped to a repository, project or workspace, or an Atlassian API token together with your account email. Give it read and write access to repositories and pull requests.',
    newTokenUrl: () => 'https://id.atlassian.com/manage-profile/security/api-tokens',
    selfHosted: false,
    usesEmail: true,
    capabilities: {
      checks: true,
      threads: true,
      resolveThreads: true,
      replyToThreads: true,
      approve: true,
      requestChanges: true,
      inlineReviewComments: true,
      labels: false,
      reviewers: false,
      actions: new Set(['close', 'merge']),
      mergeMethods: new Set(['merge', 'squash', 'rebase']),
    },
  },
  'azure-devops': {
    kind: 'azure-devops',
    label: 'Azure DevOps',
    publicHost: 'dev.azure.com',
    terminology: { singular: 'pull request', plural: 'pull requests', short: 'PR' },
    cli: { executable: 'az', label: 'Azure CLI', loginCommand: 'az login' },
    tokenEnvironmentVariables: ['AZURE_DEVOPS_EXT_PAT'],
    tokenLabel: 'Personal access token',
    tokenHelp:
      'Needs Code (read and write) and Build (read). Without a token, the Azure CLI login is used through az account get-access-token.',
    newTokenUrl: () => 'https://dev.azure.com/_usersSettings/tokens',
    selfHosted: false,
    usesEmail: false,
    capabilities: {
      checks: true,
      threads: true,
      resolveThreads: true,
      replyToThreads: true,
      approve: true,
      requestChanges: true,
      inlineReviewComments: true,
      labels: true,
      reviewers: true,
      actions: new Set(['close', 'reopen', 'ready', 'draft', 'merge']),
      mergeMethods: new Set(['merge', 'squash', 'rebase']),
    },
  },
  forgejo: {
    kind: 'forgejo',
    label: 'Forgejo / Gitea',
    publicHost: 'codeberg.org',
    terminology: { singular: 'pull request', plural: 'pull requests', short: 'PR' },
    cli: null,
    tokenEnvironmentVariables: ['FORGEJO_TOKEN', 'GITEA_TOKEN'],
    tokenLabel: 'Access token',
    tokenHelp: 'Needs read and write access to repositories and issues.',
    newTokenUrl: host => `https://${host}/user/settings/applications`,
    selfHosted: true,
    usesEmail: false,
    capabilities: {
      checks: true,
      threads: true,
      // Forgejo and Gitea resolve conversations only in their web page.
      resolveThreads: false,
      replyToThreads: true,
      approve: true,
      requestChanges: true,
      inlineReviewComments: true,
      labels: true,
      reviewers: true,
      actions: new Set(['close', 'reopen', 'merge', 'update-branch']),
      mergeMethods: new Set(['merge', 'squash', 'rebase']),
    },
  },
}

export const forgeDefinition = (kind: ForgeKind): ForgeDefinition => FORGE_DEFINITIONS[kind]

/** Lowercase, with an optional port. */
export const forgeHostSchema = Schema.String.check(
  Schema.isMaxLength(253),
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::[0-9]{1,5})?$/),
)
const isForgeHost = Schema.is(forgeHostSchema)

export function normalizeForgeHost(value: string): string | null {
  const trimmed = value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
  return isForgeHost(trimmed) ? trimmed : null
}

/** `path` keeps nested groups and has no `.git` suffix. */
export interface ParsedRemote {
  readonly host: string
  readonly path: string
  readonly transport: 'https' | 'http' | 'ssh'
}

const SCP_REMOTE = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/

export function parseGitRemote(remoteUrl: string): ParsedRemote | null {
  const raw = remoteUrl.trim()
  if (!raw || raw.includes('\0')) return null
  let host: string
  let path: string
  let transport: ParsedRemote['transport']
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    let url: URL
    try {
      url = new URL(raw)
      path = decodeURIComponent(url.pathname)
    } catch {
      return null
    }
    const scheme = url.protocol.slice(0, -1).toLowerCase()
    if (scheme === 'https' || scheme === 'http') transport = scheme
    else if (scheme === 'ssh' || scheme === 'git+ssh') transport = 'ssh'
    else return null
    // An SSH port is not the web port.
    host = transport === 'ssh' ? url.hostname : url.host
  } else {
    const match = SCP_REMOTE.exec(raw)
    if (!match?.[1] || !match[2] || /^[a-z]$/i.test(match[1])) return null
    host = match[1]
    path = match[2]
    transport = 'ssh'
  }
  const normalizedHost = normalizeForgeHost(host)
  const normalizedPath = path
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/i, '')
    .replace(/\/{2,}/g, '/')
  if (!normalizedHost || !normalizedPath || normalizedPath.split('/').some(part => part === '..' || part === '.'))
    return null
  return { host: normalizedHost, path: normalizedPath, transport }
}

/** `host` is where the web UI and API live. */
export interface ForgeRemote {
  readonly kind: ForgeKind
  readonly host: string
  /**
   * `owner/name`; `group/sub/project` on GitLab; `organization/project/_git/repository` on Azure
   * DevOps.
   */
  readonly repository: string
  readonly webUrl: string
}

function azureRemote(parsed: ParsedRemote): { host: string; repository: string } | null {
  const segments = parsed.path.split('/')
  if (parsed.host === 'ssh.dev.azure.com' || parsed.host === 'vs-ssh.visualstudio.com') {
    // git@ssh.dev.azure.com:v3/{organization}/{project}/{repository}
    const [version, organization, project, repository] = segments
    if (version !== 'v3' || !organization || !project || !repository || segments.length !== 4) return null
    return { host: 'dev.azure.com', repository: `${organization}/${project}/_git/${repository}` }
  }
  const legacy = /^([a-z0-9-]+)\.visualstudio\.com$/.exec(parsed.host)
  const gitIndex = segments.indexOf('_git')
  if (gitIndex < 0 || gitIndex !== segments.length - 2) return null
  const repository = segments[gitIndex + 1]
  const before = segments.slice(0, gitIndex).filter(part => part.toLowerCase() !== 'defaultcollection')
  if (legacy?.[1]) {
    const organization = legacy[1]
    const project = before[0] ?? repository
    if (!repository || !project || before.length > 1) return null
    return { host: 'dev.azure.com', repository: `${organization}/${project}/_git/${repository}` }
  }
  if (parsed.host !== 'dev.azure.com') return null
  const [organization, project = repository] = before
  if (!organization || !project || !repository || before.length > 2) return null
  return { host: 'dev.azure.com', repository: `${organization}/${project}/_git/${repository}` }
}

function isAzureHost(host: string): boolean {
  return (
    host === 'dev.azure.com' ||
    host === 'ssh.dev.azure.com' ||
    host === 'vs-ssh.visualstudio.com' ||
    host.endsWith('.visualstudio.com')
  )
}

export function builtInForgeForHost(host: string): ForgeKind | null {
  const name = host.replace(/:\d+$/, '')
  if (name === 'github.com' || name.endsWith('.ghe.com')) return 'github'
  if (name === 'gitlab.com' || name === 'altssh.gitlab.com') return 'gitlab'
  if (name === 'bitbucket.org' || name === 'altssh.bitbucket.org') return 'bitbucket'
  if (isAzureHost(name)) return 'azure-devops'
  if (name === 'codeberg.org') return 'forgejo'
  const labels = name.split('.')
  if (labels.includes('gitlab')) return 'gitlab'
  if (labels.includes('forgejo') || labels.includes('gitea')) return 'forgejo'
  if (labels.includes('github')) return 'github'
  return null
}

/**
 * `configuredHosts` wins over built-in recognition, so a self-hosted instance can use any hostname.
 */
export function recognizeForgeRemote(
  remoteUrl: string,
  configuredHosts: Readonly<Record<string, ForgeKind>> = {},
): ForgeRemote | null {
  const parsed = parseGitRemote(remoteUrl)
  if (!parsed) return null
  const kind = configuredHosts[parsed.host] ?? builtInForgeForHost(parsed.host)
  if (!kind) return null
  if (kind === 'azure-devops') {
    const azure = azureRemote(parsed)
    if (!azure) return null
    const [organization, project, , repository] = azure.repository.split('/')
    return {
      kind,
      host: azure.host,
      repository: azure.repository,
      webUrl: `https://dev.azure.com/${encodeURIComponent(organization ?? '')}/${encodeURIComponent(project ?? '')}/_git/${encodeURIComponent(repository ?? '')}`,
    }
  }
  const segments = parsed.path.split('/')
  if (segments.length < 2 || (kind !== 'gitlab' && segments.length !== 2)) return null
  const host =
    parsed.host === 'altssh.gitlab.com'
      ? 'gitlab.com'
      : parsed.host === 'altssh.bitbucket.org'
        ? 'bitbucket.org'
        : parsed.host
  const scheme = parsed.transport === 'http' ? 'http' : 'https'
  return { kind, host, repository: parsed.path, webUrl: `${scheme}://${host}/${parsed.path}` }
}

export function forgePullRequestUrl(remote: Pick<ForgeRemote, 'kind' | 'webUrl'>, number: number): string {
  switch (remote.kind) {
    case 'github':
      return `${remote.webUrl}/pull/${number}`
    case 'gitlab':
      return `${remote.webUrl}/-/merge_requests/${number}`
    case 'bitbucket':
      return `${remote.webUrl}/pull-requests/${number}`
    case 'azure-devops':
      return `${remote.webUrl}/pullrequest/${number}`
    case 'forgejo':
      return `${remote.webUrl}/pulls/${number}`
  }
}

/** The URL can come from any text: a host recognized only by its name is refused, so it never receives credentials. */
export function recognizePullRequestUrl(
  value: string,
  configuredHosts: Readonly<Record<string, ForgeKind>> = {},
): { readonly remote: ForgeRemote; readonly number: number } | null {
  const repositoryUrl = value.replace(
    /\/(?:-\/merge_requests|pull-requests|pullrequest|pulls?)\/[1-9]\d*(?:[/?#].*)?$/i,
    '',
  )
  const remote = /^https:\/\//i.test(value) ? recognizeForgeRemote(repositoryUrl, configuredHosts) : null
  if (!remote) return null
  if (forgeDefinition(remote.kind).publicHost !== remote.host && !configuredHosts[remote.host]) return null
  const number = parseForgePullRequestUrl(remote, value)
  return number === null ? null : { remote, number }
}

const numberIn = (pattern: RegExp, text: string): number | null => {
  const number = Number(pattern.exec(text)?.[1])
  return Number.isSafeInteger(number) && number > 0 ? number : null
}

/** Reads the message the forge writes on main, because a squash merge leaves no other trace of the pull request. */
export function mergedPullRequestNumber(
  remote: Pick<ForgeRemote, 'kind' | 'repository'>,
  message: string,
): number | null {
  const subject = message.trimStart().split(/\r?\n/, 1)[0]?.trimEnd() ?? ''
  switch (remote.kind) {
    case 'github':
      return numberIn(/^Merge pull request #(\d+) from /, subject) ?? numberIn(/ \(#(\d+)\)$/, subject)
    case 'forgejo':
      return numberIn(/^Merge pull request '.*' \(#(\d+)\) from /, subject) ?? numberIn(/ \(#(\d+)\)$/, subject)
    case 'gitlab': {
      const [, repository, number] = /^See merge request (\S*)!(\d+)\s*$/m.exec(message) ?? []
      return repository?.toLowerCase() === remote.repository.toLowerCase() ? Number(number) : null
    }
    case 'bitbucket':
      return numberIn(/\(pull request #(\d+)\)$/, subject)
    case 'azure-devops':
      return numberIn(/^Merged PR (\d+): /, subject)
  }
}

export function revertedPullRequestNumber(
  remote: Pick<ForgeRemote, 'kind' | 'repository'>,
  message: string,
): number | null {
  const original = /^\s*Revert "(.*)"/.exec(message)?.[1]
  return (
    numberIn(/^Reverts (?:[\w.-]+\/[\w.-]+)?#(\d+)\b/m, message) ??
    numberIn(/^This reverts merge request \S*!(\d+)/m, message) ??
    (original ? mergedPullRequestNumber(remote, original) : null)
  )
}

export function parseForgePullRequestUrl(remote: Pick<ForgeRemote, 'kind' | 'webUrl'>, value: string): number | null {
  let link: URL
  let base: URL
  let prefix: string
  let path: string
  try {
    link = new URL(value.trim())
    base = new URL(remote.webUrl)
    prefix = decodeURIComponent(base.pathname).replace(/\/$/, '').toLowerCase()
    path = decodeURIComponent(link.pathname).replace(/\/$/, '')
  } catch {
    return null
  }
  if (!['http:', 'https:'].includes(link.protocol) || link.host.toLowerCase() !== base.host.toLowerCase()) return null
  if (!path.toLowerCase().startsWith(`${prefix}/`)) return null
  const rest = path.slice(prefix.length + 1)
  const pattern = {
    github: /^pull\/([1-9]\d*)(?:\/.*)?$/,
    gitlab: /^-\/merge_requests\/([1-9]\d*)(?:\/.*)?$/,
    bitbucket: /^pull-requests\/([1-9]\d*)(?:\/.*)?$/,
    'azure-devops': /^pullrequest\/([1-9]\d*)(?:\/.*)?$/i,
    forgejo: /^pulls\/([1-9]\d*)(?:\/.*)?$/,
  }[remote.kind]
  const number = Number(pattern.exec(rest)?.[1])
  return Number.isSafeInteger(number) && number > 0 ? number : null
}
