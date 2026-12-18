import { CommandError, type CommandRun, makeRecordingCommandRunner } from '@watchtower/core/ports/process'
import {
  discoverSourceControl,
  GH_ACCOUNT_ARGS,
  parseGhConfigUser,
  parseGhVersion,
  parseGitVersion,
} from '@watchtower/infrastructure/filesystem/source-control-discovery'
import { SourceControlRpcGroup } from '@watchtower/shared/rpc/source-control'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Logger from 'effect/Logger'
import * as References from 'effect/References'
import * as RpcTest from 'effect/rpc/RpcTest'
import { describe, expect, it } from 'vitest'

import { sourceControlHandlers } from '@/platform/electron/main/rpc/source-control-handlers.js'
import { sourceControlSettingsMemoryLayer } from '@/platform/electron/main/source-control-settings-store.js'

const ACCOUNT = 'octocat-private-login'
const TOKEN = 'gho_secretTokenValue1234567890'

const spawnFailure = (command: string) => Effect.fail(new CommandError({ reason: 'spawn', message: 'ENOENT', command }))

/** `account` is what `gh config get user` prints. glab and az are absent unless a response is given. */
function fakeRunner(responses: {
  git?: string | null
  gh?: string | null
  account?: string | null
  glab?: string | null
  az?: string | null
  azAccount?: string | null
}) {
  const respond: CommandRun = (command, args) => {
    if (command === 'glab') {
      return responses.glab == null ? spawnFailure(command) : Effect.succeed({ stdout: responses.glab, exitCode: 0 })
    }
    if (command === 'az') {
      if (args[0] === 'version')
        return responses.az == null ? spawnFailure(command) : Effect.succeed({ stdout: responses.az, exitCode: 0 })
      return Effect.succeed(
        responses.azAccount == null ? { stdout: '', exitCode: 1 } : { stdout: responses.azAccount + '\n', exitCode: 0 },
      )
    }
    if (command === 'git') {
      return responses.git == null ? spawnFailure(command) : Effect.succeed({ stdout: responses.git, exitCode: 0 })
    }
    if (args[0] === '--version') {
      return responses.gh == null ? spawnFailure(command) : Effect.succeed({ stdout: responses.gh, exitCode: 0 })
    }
    if (args[0] === 'auth') {
      return Effect.succeed({ stdout: TOKEN + '\n', exitCode: 0 })
    }
    if (args[0] === 'config') {
      return Effect.succeed(
        responses.account == null ? { stdout: '', exitCode: 1 } : { stdout: responses.account + '\n', exitCode: 0 },
      )
    }
    return Effect.fail(new CommandError({ reason: 'spawn', message: 'unexpected command', command }))
  }
  return makeRecordingCommandRunner(respond)
}

describe('source control output parsing', () => {
  it('reads the git version', () => {
    expect(parseGitVersion('git version 2.43.0.windows.1\n')).toBe('2.43.0.windows.1')
    expect(parseGitVersion('git version 2.39.5 (Apple Git-154)')).toBe('2.39.5')
    expect(parseGitVersion('command not found')).toBeNull()
  })

  it('reads the gh version', () => {
    expect(parseGhVersion('gh version 2.40.1 (2023-12-13)\nhttps://github.com/cli/cli/releases/tag/v2.40.1')).toBe(
      '2.40.1',
    )
    expect(parseGhVersion('')).toBeNull()
  })

  it('reads the account gh recorded locally', () => {
    expect(parseGhConfigUser(`${ACCOUNT}\n`)).toBe(ACCOUNT)
    expect(parseGhConfigUser('  octocat \r\n')).toBe('octocat')
    expect(parseGhConfigUser('')).toBeNull()
    expect(parseGhConfigUser('\n')).toBeNull()
  })
})

const AZ_ACCOUNT = 'private-user@example.invalid'
const notRequired = (kind: 'bitbucket' | 'forgejo') => ({ kind, cli: 'not-required', version: null, account: null })
const unavailable = (kind: 'gitlab' | 'azure-devops') => ({ kind, cli: 'unavailable', version: null, account: null })
/** The per-forge list, in FORGE_KINDS order, with glab and az absent unless given. */
const forges = (
  github: { cli: string; version: string | null; account: string | null },
  gitlab: object = unavailable('gitlab'),
  azure: object = unavailable('azure-devops'),
) => [{ kind: 'github', ...github }, gitlab, notRequired('bitbucket'), azure, notRequired('forgejo')]

describe('discoverSourceControl', () => {
  const run = (responses: Parameters<typeof fakeRunner>[0]) =>
    Effect.runPromise(discoverSourceControl.pipe(Effect.provide(fakeRunner(responses).layer)))

  it('reports a signed-in gh with its account', async () => {
    await expect(
      run({ git: 'git version 2.43.0', gh: 'gh version 2.40.1 (2023-12-13)', account: ACCOUNT }),
    ).resolves.toEqual({
      git: { available: true, version: '2.43.0' },
      github: { cli: 'ready', version: '2.40.1', account: ACCOUNT },
      forges: forges({ cli: 'ready', version: '2.40.1', account: ACCOUNT }),
    })
  })

  it('reports a gh with no recorded account as unauthenticated', async () => {
    await expect(run({ git: 'git version 2.43.0', gh: 'gh version 2.40.1' })).resolves.toEqual({
      git: { available: true, version: '2.43.0' },
      github: { cli: 'unauthenticated', version: '2.40.1', account: null },
      forges: forges({ cli: 'unauthenticated', version: '2.40.1', account: null }),
    })
  })

  it('reports missing tools as unavailable instead of failing', async () => {
    await expect(run({})).resolves.toEqual({
      git: { available: false, version: null },
      github: { cli: 'unavailable', version: null, account: null },
      forges: forges({ cli: 'unavailable', version: null, account: null }),
    })
  })

  it('reports an installed glab and the account of the Azure CLI profile', async () => {
    const result = await run({
      git: 'git version 2.43.0',
      glab: 'glab version 1.46.1 (2024-09-04)',
      az: JSON.stringify({ 'azure-cli': '2.67.0' }),
      azAccount: AZ_ACCOUNT,
    })
    expect(result.forges).toEqual(
      forges(
        { cli: 'unavailable', version: null, account: null },
        { kind: 'gitlab', cli: 'installed', version: '1.46.1', account: null },
        { kind: 'azure-devops', cli: 'ready', version: '2.67.0', account: AZ_ACCOUNT },
      ),
    )
    const signedOut = await run({ az: JSON.stringify({ 'azure-cli': '2.67.0' }) })
    expect(signedOut.forges[3]).toEqual({
      kind: 'azure-devops',
      cli: 'unauthenticated',
      version: '2.67.0',
      account: null,
    })
  })

  it('runs only local commands, each time, and never gh auth status', async () => {
    const runner = fakeRunner({
      git: 'git version 2.43.0',
      gh: 'gh version 2.40.1',
      account: ACCOUNT,
      glab: 'glab 1.22.0',
      az: JSON.stringify({ 'azure-cli': '2.67.0' }),
      azAccount: AZ_ACCOUNT,
    })
    await Effect.runPromise(discoverSourceControl.pipe(Effect.provide(runner.layer)))
    await Effect.runPromise(discoverSourceControl.pipe(Effect.provide(runner.layer)))
    const commands = runner.calls.map(call => [call.command, ...call.args].join(' '))
    expect(commands.slice().sort()).toEqual(
      [
        ...Array(2).fill([
          'git --version',
          'gh --version',
          'gh config get user --host github.com',
          'glab --version',
          'az version --output json',
          'az account show --query user.name --output tsv',
        ]),
      ]
        .flat()
        .sort(),
    )
    expect(runner.calls.some(call => call.args.includes('auth'))).toBe(false)
    expect(runner.calls.some(call => call.args.includes('get-access-token'))).toBe(false)
    expect(['gh', ...GH_ACCOUNT_ARGS].join(' ')).toBe('gh config get user --host github.com')
    expect(runner.calls.every(call => call.options.env?.['GH_PROMPT_DISABLED'] === '1')).toBe(true)
  })

  it('never returns the token', async () => {
    const result = await run({ git: 'git version 2.43.0', gh: 'gh version 2.40.1', account: ACCOUNT })
    expect(JSON.stringify(result)).not.toContain(TOKEN)
  })

  it('never writes the account or token to the log', async () => {
    const lines: string[] = []
    const capture = Logger.make<unknown, undefined>(options => {
      lines.push(JSON.stringify([options.message, options.fiber.getRef(References.CurrentLogAnnotations)]))
    })
    const logging = Layer.merge(Logger.layer([capture]), Layer.succeed(References.MinimumLogLevel, 'All'))
    await Effect.runPromise(
      discoverSourceControl.pipe(
        Effect.provide(
          fakeRunner({
            git: 'git version 2.43.0',
            gh: 'gh version 2.40.1',
            account: ACCOUNT,
            az: JSON.stringify({ 'azure-cli': '2.67.0' }),
            azAccount: AZ_ACCOUNT,
          }).layer,
        ),
        Effect.provide(logging),
      ),
    )
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.join('\n')).not.toContain(ACCOUNT)
    expect(lines.join('\n')).not.toContain(TOKEN)
    expect(lines.join('\n')).not.toContain(AZ_ACCOUNT)
  })
})

describe('sourceControl:discover RPC', () => {
  it('serves discovery through the handler layer', async () => {
    const handlers = sourceControlHandlers.pipe(
      Layer.provide(
        Layer.merge(
          fakeRunner({ git: 'git version 2.43.0', gh: 'gh version 2.40.1', account: ACCOUNT }).layer,
          sourceControlSettingsMemoryLayer(),
        ),
      ),
    )
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(SourceControlRpcGroup)
        return yield* client['sourceControl:discover']({})
      }).pipe(Effect.scoped, Effect.provide(handlers)),
    )
    expect(result.github).toEqual({ cli: 'ready', version: '2.40.1', account: ACCOUNT })
    expect(result.forges.map(forge => forge.kind)).toEqual(['github', 'gitlab', 'bitbucket', 'azure-devops', 'forgejo'])
    expect(JSON.stringify(result)).not.toContain(TOKEN)
    expect(result.git.available).toBe(true)
  })
})
