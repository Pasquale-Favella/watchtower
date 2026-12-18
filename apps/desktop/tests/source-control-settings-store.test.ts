import { SecretCipher } from '@watchtower/core/ports/secret-cipher'
import { SourceControlSettingsStore } from '@watchtower/core/ports/source-control-settings'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Redacted from 'effect/Redacted'
import { describe, expect, it } from 'vitest'

import {
  sourceControlSettingsMemoryPersistence,
  sourceControlSettingsStoreLayer,
} from '@/platform/electron/main/source-control-settings-store.js'

const reversible = Layer.succeed(
  SecretCipher,
  SecretCipher.of({
    isAvailable: Effect.succeed(true),
    encrypt: value => Effect.succeed(Buffer.from(`sealed:${value}`).toString('base64')),
    decrypt: value =>
      Effect.succeed(
        Buffer.from(value, 'base64')
          .toString('utf8')
          .replace(/^sealed:/, ''),
      ),
  }),
)

function rig(initial?: string, cipher: Layer.Layer<SecretCipher> = reversible) {
  const persistence = sourceControlSettingsMemoryPersistence(initial)
  const layer = sourceControlSettingsStoreLayer({ persistence }).pipe(Layer.provide(cipher))
  return {
    persistence,
    run: <A, E>(use: (store: SourceControlSettingsStore['Service']) => Effect.Effect<A, E>) =>
      Effect.runPromise(Effect.scoped(Effect.flatMap(SourceControlSettingsStore, use).pipe(Effect.provide(layer)))),
  }
}

describe('source control settings store', () => {
  it('lists every forge with its public host, and never shows a token back', async () => {
    const store = rig()
    const view = await store.run(settings =>
      Effect.gen(function* () {
        yield* settings.apply({ _tag: 'set-token', forge: 'github', host: 'github.com', token: 'ghp_secret' })
        return yield* settings.view
      }),
    )
    expect(view.forges.map(forge => forge.kind)).toEqual(['github', 'gitlab', 'bitbucket', 'azure-devops', 'forgejo'])
    expect(view.forges[0]?.hosts).toEqual([
      { host: 'github.com', enabled: true, account: null, hasToken: true, builtIn: true },
    ])
    expect(JSON.stringify(view)).not.toContain('ghp_secret')
    expect(store.persistence.contents()).not.toContain('ghp_secret')
  })

  it('resolves credentials for routing: token, account, disabled hosts and self-hosted forges', async () => {
    const store = rig()
    const result = await store.run(settings =>
      Effect.gen(function* () {
        yield* settings.apply({
          _tag: 'set-host',
          forge: 'github',
          host: 'git.corp.example',
          enabled: true,
          account: 'me',
        })
        yield* settings.apply({ _tag: 'set-host', forge: 'gitlab', host: 'gitlab.com', enabled: false, account: null })
        yield* settings.apply({ _tag: 'set-token', forge: 'azure-devops', host: 'dev.azure.com', token: 'pat' })
        return {
          hosts: yield* settings.configuredHosts,
          corp: yield* settings.credentials('github', 'git.corp.example'),
          gitlab: yield* settings.credentials('gitlab', 'gitlab.com'),
          azure: yield* settings.credentials('azure-devops', 'dev.azure.com'),
        }
      }),
    )
    expect(result.hosts).toMatchObject({ 'git.corp.example': 'github', 'dev.azure.com': 'azure-devops' })
    expect(result.corp).toMatchObject({ enabled: true, account: 'me', token: null })
    expect(result.gitlab.enabled).toBe(false)
    expect(result.azure.token && Redacted.value(result.azure.token)).toBe('pat')
  })

  it('refuses self-hosted hosts for cloud-only forges, removing a built-in host and a misplaced email', async () => {
    const store = rig()
    const codes = await store.run(settings =>
      Effect.all(
        [
          settings.apply({
            _tag: 'set-host',
            forge: 'bitbucket',
            host: 'bb.corp.example',
            enabled: true,
            account: null,
          }),
          settings.apply({ _tag: 'remove-host', forge: 'github', host: 'github.com' }),
          settings.apply({ _tag: 'set-email', forge: 'github', email: 'me@example.com' }),
        ].map(effect => Effect.flip(effect).pipe(Effect.map(error => error.code))),
      ),
    )
    expect(codes).toEqual(['invalid-settings', 'built-in-host', 'invalid-settings'])
  })

  it('rejects a token when the OS cannot encrypt and leaves the file untouched', async () => {
    const store = rig(undefined, SecretCipher.unavailable)
    const code = await store.run(settings =>
      Effect.flip(settings.apply({ _tag: 'set-token', forge: 'gitlab', host: 'gitlab.com', token: 'glpat' })).pipe(
        Effect.map(error => error.code),
      ),
    )
    expect(code).toBe('encryption-unavailable')
    expect(store.persistence.contents()).toBeUndefined()
  })

  it('keeps unknown forges and valid entries next to a malformed one', async () => {
    const initial = JSON.stringify({
      version: 1,
      forges: {
        'future-forge': { anything: true },
        github: { hosts: { 'git.corp.example': { enabled: false }, 'bad host': { enabled: true } } },
      },
    })
    const store = rig(initial)
    await store.run(settings =>
      Effect.gen(function* () {
        expect((yield* settings.credentials('github', 'git.corp.example')).enabled).toBe(false)
        yield* settings.apply({ _tag: 'set-email', forge: 'bitbucket', email: 'me@example.com' })
      }),
    )
    const written = JSON.parse(store.persistence.contents() ?? '{}')
    expect(written.forges['future-forge']).toEqual({ anything: true })
    expect(written.forges.github.hosts).toEqual({ 'git.corp.example': { enabled: false } })
    expect(written.forges.bitbucket).toEqual({ email: 'me@example.com' })
  })
})
