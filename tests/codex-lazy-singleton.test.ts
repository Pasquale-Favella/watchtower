import { homedir } from 'node:os'
import { join } from 'node:path'

import { Effect, Layer } from 'effect'
import { describe, expect, it } from 'vitest'

import type { AppConfig } from '../src/infrastructure/config/app-config.js'
import { codex } from '../src/infrastructure/provider-adapters/codex.js'
import type { Provider } from '../src/infrastructure/provider-adapters/types.js'
import { ambientAppConfig, appConfigWithPaths } from './support/app-config.js'

async function probeRoots(
  provider: Pick<Provider<AppConfig>, 'name' | 'probeRootsEffect'>,
  config: Layer.Layer<AppConfig> = ambientAppConfig,
) {
  if (!provider.probeRootsEffect) throw new Error(`${provider.name} does not expose probe roots`)
  return Effect.runPromise(provider.probeRootsEffect().pipe(Effect.provide(config)))
}

// The `codex` module singleton resolves its dir LAZILY, like every other seam
// (`opencode`, `crush`, `claude`): `probeRootsEffect()` reads `AppConfig.paths`
// each time it runs, so the record of the Effect's own `AppConfig` is honoured.
// That is the whole point — the provider registry (`providers/index.ts`)
// imports the singleton, and module bodies evaluate BEFORE any composition root
// builds its `AppConfig`, so a module-root `createCodexProvider(undefined, paths)`
// would freeze a record the root never chose. No case writes `process.env`.
describe('codex singleton (lazy AppPaths resolution)', () => {
  it('honours the AppConfig its Effect runs under, not one fixed at import', async () => {
    // What the ambient AppConfig reports: the `process.env` value used
    // verbatim, else the homedir default. Read-only, never written.
    const ambient = process.env['CODEX_HOME'] ?? join(homedir(), '.codex')
    const before = await probeRoots(codex)
    expect(before[0]?.path).toBe(join(ambient, 'sessions'))

    const after = await probeRoots(codex, appConfigWithPaths({ codexHome: '/pinned/codex-home' }))
    expect(after[0]?.path).toBe(join('/pinned/codex-home', 'sessions'))
    expect(after[1]?.path).toBe(join('/pinned/codex-home', 'archived_sessions'))
  })

  it('resolves per run, so the dir is not memoized after the first', async () => {
    expect((await probeRoots(codex, appConfigWithPaths({ codexHome: '/first/codex-home' })))[0]?.path).toBe(
      join('/first/codex-home', 'sessions'),
    )
    expect((await probeRoots(codex, appConfigWithPaths({ codexHome: '/second/codex-home' })))[0]?.path).toBe(
      join('/second/codex-home', 'sessions'),
    )
  })

  it('uses a defined-empty home verbatim (?? parity, never the homedir default)', async () => {
    // `codexHome` is a RESOLVED record field, so `''` is a real value here:
    // the seam's `??` must keep it, exactly as it keeps a defined-empty
    // `process.env['CODEX_HOME']`.
    const roots = await probeRoots(codex, appConfigWithPaths({ codexHome: '' }))
    expect(roots[0]?.path).toBe(join('', 'sessions'))
    expect(roots[1]?.path).toBe(join('', 'archived_sessions'))
  })
})
