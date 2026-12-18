import { CommandRunner } from '@watchtower/core/ports/process'
import type { ForgeDiscovery, SourceControlDiscovery } from '@watchtower/shared/rpc/source-control'
import { FORGE_KINDS, type ForgeKind } from '@watchtower/shared/schemas/forges'
import * as Effect from 'effect/Effect'

import { commandEnvironment, LOCAL_TIMEOUT_MS } from './project-provisioner.js'

/** `git version 2.43.0.windows.1` -> `2.43.0.windows.1`. */
export function parseGitVersion(output: string): string | null {
  return /^git version (\S+)/m.exec(output)?.[1] ?? null
}

/** `gh version 2.40.1 (2023-12-13)` -> `2.40.1`. */
export function parseGhVersion(output: string): string | null {
  return /^gh version (\S+)/m.exec(output)?.[1] ?? null
}

/**
 * The account from `gh config get user --host github.com`: a bare login read from the local hosts.yml. Empty output
 * means no account is recorded.
 */
export function parseGhConfigUser(output: string): string | null {
  const account = output.trim()
  return account === '' ? null : account
}

/**
 * Every gh command discovery runs besides `--version`. It reads the account from the local hosts.yml: no `gh auth`
 * subcommand runs, because those can refresh credentials over the network and print the raw token.
 */
export const GH_ACCOUNT_ARGS = ['config', 'get', 'user', '--host', 'github.com'] as const

/** `glab version 1.46.1 (2024-09-04)` or `glab 1.22.0` -> `1.46.1`. */
export function parseGlabVersion(output: string): string | null {
  return /^glab(?: version)? v?(\d[^\s]*)/m.exec(output)?.[1] ?? null
}

/** `az version -o json` -> the `azure-cli` version. */
export function parseAzVersion(output: string): string | null {
  try {
    const parsed: unknown = JSON.parse(output)
    const version =
      parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>)['azure-cli'] : null
    return typeof version === 'string' && version ? version : null
  } catch {
    return null
  }
}

/** `az account show --query user.name -o tsv`: the signed-in user, read from the local profile. */
export function parseAzAccount(output: string): string | null {
  const account = output.trim()
  return account === '' ? null : account
}

/** Every command discovery runs for Azure besides its version: the local profile, never a token. */
export const AZ_ACCOUNT_ARGS = ['account', 'show', '--query', 'user.name', '--output', 'tsv'] as const

const probe = (tool: string, args: readonly string[]) =>
  Effect.gen(function* () {
    const runner = yield* CommandRunner
    return yield* runner.run(tool, args, {
      timeoutMs: LOCAL_TIMEOUT_MS,
      env: commandEnvironment,
      extendEnv: true,
      windowsHide: true,
    })
  }).pipe(Effect.result)

type ProbeResult = Effect.Success<ReturnType<typeof probe>>

const probeGitHub = Effect.fnUntraced(function* (ghResult: ProbeResult) {
  if (ghResult._tag === 'Failure' || ghResult.success.exitCode !== 0)
    return { cli: 'unavailable' as const, version: null, account: null }
  const version = parseGhVersion(ghResult.success.stdout)
  const configured = yield* probe('gh', GH_ACCOUNT_ARGS)
  const account =
    configured._tag === 'Success' && configured.success.exitCode === 0
      ? parseGhConfigUser(configured.success.stdout)
      : null
  return { cli: account === null ? ('unauthenticated' as const) : ('ready' as const), version, account }
})

/** glab's sign-in cannot be read offline without printing its token, so an installed glab reports `installed`. */
const probeGitLab = Effect.gen(function* () {
  const result = yield* probe('glab', ['--version'])
  const version =
    result._tag === 'Success' && result.success.exitCode === 0 ? parseGlabVersion(result.success.stdout) : null
  return {
    kind: 'gitlab' as const,
    cli: version === null ? ('unavailable' as const) : ('installed' as const),
    version,
    account: null,
  }
})

const probeAzure = Effect.gen(function* () {
  const result = yield* probe('az', ['version', '--output', 'json'])
  const version =
    result._tag === 'Success' && result.success.exitCode === 0 ? parseAzVersion(result.success.stdout) : null
  if (version === null) return { kind: 'azure-devops' as const, cli: 'unavailable' as const, version, account: null }
  const shown = yield* probe('az', AZ_ACCOUNT_ARGS)
  const account = shown._tag === 'Success' && shown.success.exitCode === 0 ? parseAzAccount(shown.success.stdout) : null
  return {
    kind: 'azure-devops' as const,
    cli: account === null ? ('unauthenticated' as const) : ('ready' as const),
    version,
    account,
  }
})

/**
 * Reads, without side effects and without the network, whether `git` and each forge CLI (`gh`, `glab`, `az`) run on
 * this computer, whether gh records an account for github.com and which account the Azure CLI profile holds. It never runs any `gh auth` subcommand (status validates credentials online,
 * token can refresh them and puts the raw token in memory). The account name is never logged: only the coarse states
 * are.
 */
export const discoverSourceControl: Effect.Effect<SourceControlDiscovery, never, CommandRunner> = Effect.gen(
  function* () {
    const [gitResult, ghResult] = yield* Effect.all([probe('git', ['--version']), probe('gh', ['--version'])], {
      concurrency: 'unbounded',
    })
    const gitVersion =
      gitResult._tag === 'Success' && gitResult.success.exitCode === 0
        ? parseGitVersion(gitResult.success.stdout)
        : null
    const git = { available: gitVersion !== null, version: gitVersion }

    const [github, gitlab, azure] = yield* Effect.all([probeGitHub(ghResult), probeGitLab, probeAzure], {
      concurrency: 'unbounded',
    })
    const found: Record<ForgeKind, ForgeDiscovery> = {
      github: { kind: 'github', ...github },
      gitlab,
      bitbucket: { kind: 'bitbucket', cli: 'not-required', version: null, account: null },
      'azure-devops': azure,
      forgejo: { kind: 'forgejo', cli: 'not-required', version: null, account: null },
    }
    yield* Effect.logDebug('Source control discovery finished', {
      git: git.available,
      github: github.cli,
      gitlab: gitlab.cli,
      azure: azure.cli,
    })
    return { git, github, forges: FORGE_KINDS.map(kind => found[kind]) }
  },
).pipe(Effect.withSpan('SourceControl.discover'))
