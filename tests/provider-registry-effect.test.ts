import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Stream from 'effect/Stream'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Provider } from '../src/infrastructure/provider-adapters/types.js'
import { deferred } from './helpers/deferred.js'

const mockState = vi.hoisted(() => ({
  load: undefined as ((name: string) => Promise<unknown>) | undefined,
}))

vi.mock('../src/infrastructure/provider-adapters/forge.js', async () => ({ forge: await mockState.load?.('forge') }))
vi.mock('../src/infrastructure/provider-adapters/zcode.js', async () => ({ zcode: await mockState.load?.('zcode') }))
vi.mock('../src/infrastructure/provider-adapters/zed.js', async () => ({ zed: await mockState.load?.('zed') }))

const optionalProviderNames = [
  'antigravity',
  'forge',
  'goose',
  'cursor',
  'opencode',
  'cursor-agent',
  'crush',
  'warp',
  'vercel-gateway',
  'zcode',
  'zed',
]

function provider(name: string): Provider {
  return {
    name,
    displayName: name,
    modelDisplayName: model => model,
    toolDisplayName: tool => tool,
    discoverSessionsEffect: () => Effect.succeed([]),
    createSessionParser: () => ({ parseStream: () => Stream.empty }),
  }
}

async function registryWithMocks(
  load: (name: string) => Promise<Provider>,
): Promise<typeof import('../src/infrastructure/provider-adapters/index.js')> {
  vi.resetModules()
  mockState.load = load
  return import('../src/infrastructure/provider-adapters/index.js')
}

afterEach(() => {
  mockState.load = undefined
  vi.resetModules()
})

describe('native optional provider registry', () => {
  it('keeps failed optional names advertised and does not retry a failed import', async () => {
    const loads = vi.fn(async () => {
      throw new Error('optional module unavailable')
    })
    const registry = await registryWithMocks(name => (name === 'zcode' ? loads() : Promise.resolve(provider(name))))

    await expect(Effect.runPromise(registry.getProviderEffect('zcode'))).resolves.toBeUndefined()
    await expect(Effect.runPromise(registry.getProviderEffect('zcode'))).resolves.toBeUndefined()
    expect(loads).toHaveBeenCalledOnce()
    expect(registry.allProviderNames()).toContain('zcode')
  })

  it('resolves core and unknown names without importing optional modules', async () => {
    const loads = vi.fn(async (name: string) => provider(name))
    const registry = await registryWithMocks(async name => {
      loads(name)
      return provider(name)
    })

    const core = await Effect.runPromise(registry.getProviderEffect('claude'))
    expect(core?.name).toBe('claude')
    await expect(Effect.runPromise(registry.getProviderEffect('unknown-provider'))).resolves.toBeUndefined()
    expect(loads).not.toHaveBeenCalled()
  })

  it('drains a pending import before its interruption completes', async () => {
    const pending = deferred<Provider>()
    const started = deferred<undefined>()
    let interruptCompleted = false
    let interruptCompletedBeforeDrain: boolean | undefined
    const registry = await registryWithMocks(async name => {
      if (name === 'zed') {
        started.resolve(undefined)
        return pending.promise.finally(() => {
          interruptCompletedBeforeDrain = interruptCompleted
        })
      }
      return provider(name)
    })
    const fiber = Effect.runFork(registry.getProviderEffect('zed'))

    await started.promise
    const interrupted = Effect.runPromise(Fiber.interrupt(fiber)).then(() => {
      interruptCompleted = true
    })
    pending.resolve(provider('zed'))
    await interrupted

    expect(interruptCompletedBeforeDrain).toBe(false)
    const exit = await Effect.runPromise(Fiber.await(fiber))
    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true)
  })

  it('shares concurrent lazy imports and preserves the canonical provider order', async () => {
    const gate = deferred<Provider>()
    const started = deferred<undefined>()
    let forgeLoads = 0
    const registry = await registryWithMocks(async name => {
      if (name === 'forge') {
        forgeLoads += 1
        started.resolve(undefined)
        return gate.promise
      }
      return provider(name)
    })

    const first = Effect.runPromise(registry.getAllProvidersEffect())
    const second = Effect.runPromise(registry.getAllProvidersEffect())
    await started.promise
    expect(forgeLoads).toBe(1)
    gate.resolve(provider('forge'))

    const [firstResult, secondResult] = await Promise.all([first, second])
    expect(firstResult.map(item => item.name).slice(-11)).toEqual(optionalProviderNames)
    expect(secondResult.map(item => item.name)).toEqual(firstResult.map(item => item.name))
    expect(forgeLoads).toBe(1)
    expect(registry.allProviderNames()).toContain('antigravity')
  })
})
