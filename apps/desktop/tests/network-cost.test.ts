import { CommandError, type CommandResult, makeRecordingCommandRunner } from '@watchtower/core/ports/process'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { NetworkCost, NetworkCostLive } from '../src/platform/electron/main/network-cost.js'

const ask = (platform: NodeJS.Platform, answer: Effect.Effect<CommandResult, CommandError>) => {
  const runner = makeRecordingCommandRunner(() => answer)
  const metered = Effect.flatMap(NetworkCost, cost => cost.metered).pipe(
    Effect.provide(NetworkCostLive(platform).pipe(Layer.provide(runner.layer))),
  )
  return { metered, calls: runner.calls }
}
const printed = (stdout: string, exitCode = 0) => Effect.succeed({ stdout, exitCode })

describe('NetworkCost', () => {
  for (const [platform, stdout, expected] of [
    ['win32', 'Unrestricted\r\n', false],
    ['win32', 'Unknown\r\n', false],
    ['win32', 'Fixed\r\n', true],
    ['win32', 'Variable\r\n', true],
    ['win32', 'Roaming\r\n', true],
    ['linux', 'u 0\n', false],
    ['linux', 'u 1\n', true],
    ['linux', 'u 2\n', false],
    ['linux', 'u 3\n', true],
    ['linux', 'u 4\n', false],
  ] as const) {
    it.effect(`reads ${JSON.stringify(stdout)} on ${platform} as metered=${expected}`, () =>
      Effect.gen(function* () {
        const { metered, calls } = ask(platform, printed(stdout))
        expect(yield* metered).toBe(expected)
        expect(calls).toHaveLength(1)
        expect(calls[0]?.options.timeoutMs).toBeGreaterThan(0)
      }),
    )
  }

  it.effect('answers not metered when the system cannot tell', () =>
    Effect.gen(function* () {
      expect(yield* ask('win32', printed('Fixed', 1)).metered).toBe(false)
      const failure = new CommandError({ reason: 'timeout', message: 'timed out', command: 'busctl' })
      expect(yield* ask('linux', Effect.fail(failure)).metered).toBe(false)
      const mac = ask('darwin', printed('Fixed'))
      expect(yield* mac.metered).toBe(false)
      expect(mac.calls).toHaveLength(0)
    }),
  )
})
