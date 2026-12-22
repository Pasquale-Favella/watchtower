import { homedir } from 'node:os'
import { join } from 'node:path'

import { Effect, Layer } from 'effect'
import { describe, expect, it } from 'vitest'

import type { AppConfig } from '../src/config/app-config.js'
import type { AppPaths } from '../src/config/environment.js'
import { codex, createCodexProvider } from '../src/provider-adapters/codex.js'
import type { Provider } from '../src/provider-adapters/types.js'
import { discoverProviderSessions } from './fixtures/provider-effects.js'
import { ambientAppConfig, appConfigWithPaths, appPathsWith } from './support/app-config.js'

async function probeRoots(
  provider: Pick<Provider<AppConfig>, 'name' | 'probeRootsEffect'>,
  config: Layer.Layer<AppConfig> = ambientAppConfig,
) {
  if (!provider.probeRootsEffect) throw new Error(`${provider.name} does not expose probe roots`)
  return Effect.runPromise(provider.probeRootsEffect().pipe(Effect.provide(config)))
}

describe('createCodexProvider (CODEX_HOME seam)', () => {
  function snapshotOf(codexHome: string): AppPaths {
    return appPathsWith({ codexHome })
  }

  it('explicit dir wins over everything', async () => {
    const provider = createCodexProvider('/explicit/codex')
    await expect(probeRoots(provider)).resolves.toEqual([
      { path: join('/explicit/codex', 'sessions'), label: 'sessions' },
      { path: join('/explicit/codex', 'archived_sessions'), label: 'archived' },
    ])
  })

  it('threaded AppPaths value is honored when no override is given', async () => {
    const provider = createCodexProvider(undefined, snapshotOf('/threaded/codex-home'))
    const roots = await probeRoots(provider)
    expect(roots[0]?.path).toBe(join('/threaded/codex-home', 'sessions'))
    expect(roots[1]?.path).toBe(join('/threaded/codex-home', 'archived_sessions'))
  })

  it('explicit override beats the threaded value', async () => {
    const provider = createCodexProvider('/explicit/codex', snapshotOf('/threaded/codex-home'))
    const roots = await probeRoots(provider)
    expect(roots[0]?.path).toBe(join('/explicit/codex', 'sessions'))
  })

  it('an empty string in the snapshot is a real value, never skipped', async () => {
    const provider = createCodexProvider(undefined, snapshotOf(''))
    const roots = await probeRoots(provider)
    // The empty home is used verbatim, never replaced by the homedir default.
    expect(roots[0]?.path).toBe(join('', 'sessions'))
    expect(roots[1]?.path).toBe(join('', 'archived_sessions'))
  })

  it('unthreaded, the provider resolves exactly the current process.env value', async () => {
    const envRaw = process.env['CODEX_HOME']
    const expected = envRaw ?? join(homedir(), '.codex')
    const roots = await probeRoots(createCodexProvider())
    expect(roots[0]?.path).toBe(join(expected, 'sessions'))
    expect(roots[1]?.path).toBe(join(expected, 'archived_sessions'))
  })

  it('discoverSessions on a missing dir resolves [] (no throw)', async () => {
    const provider = createCodexProvider('/definitely/missing/codex-dir-tr')
    await expect(discoverProviderSessions(provider)).resolves.toEqual([])
  })

  it('unpinned, reads the codex home off the AppConfig the Effect runs under', async () => {
    const roots = await probeRoots(createCodexProvider(), appConfigWithPaths({ codexHome: '/fake/env/codex-home' }))
    expect(roots[0]?.path).toBe(join('/fake/env/codex-home', 'sessions'))
  })

  it('an explicit dir still beats the AppConfig codex home (precedence is not resolution timing)', async () => {
    const roots = await probeRoots(
      createCodexProvider('/explicit/codex'),
      appConfigWithPaths({ codexHome: '/fake/env/codex-home' }),
    )
    expect(roots[0]?.path).toBe(join('/explicit/codex', 'sessions'))
  })

  it('the module singleton the provider registry imports still resolves roots', async () => {
    const roots = await probeRoots(codex)
    // The path depends on this machine, so only the shape is asserted.
    expect(roots).toHaveLength(2)
    expect(roots[0]?.label).toBe('sessions')
    expect(roots[1]?.label).toBe('archived')
    expect(typeof roots[0]?.path).toBe('string')
  })
})
