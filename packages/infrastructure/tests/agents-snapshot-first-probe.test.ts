import { describe, expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as TestClock from 'effect/testing/TestClock'

import type { HarnessInfo } from '../src/agent-harnesses/detect.js'
import { HarnessProbe, HarnessSnapshot, harnessSnapshotLayer } from '../src/agent-harnesses/snapshot.js'
import { OperationalLog } from '../src/logging/operational-log.js'

const claude: HarnessInfo = {
  instanceId: 'claude',
  name: 'claude',
  kind: 'claude',
  displayName: 'Claude Code',
  bin: 'claude',
  scrubEnv: [],
}

/** Detection is immediate; each probe is counted when it starts. */
function countingSnapshot(detect: Effect.Effect<HarnessInfo[]> = Effect.succeed([claude])) {
  const probes = { started: 0 }
  const layer = harnessSnapshotLayer({
    detect: () => detect,
    onChange: () => {},
    readPath: () => '/bin',
    firstProbeDelay: '5 seconds',
  }).pipe(
    Layer.provide(
      Layer.merge(
        OperationalLog.layer,
        HarnessProbe.layerWithProbe(() =>
          Effect.sync(() => {
            probes.started += 1
            return { status: 'ready', auth: { status: 'configured' } }
          }),
        ),
      ),
    ),
  )
  return { probes, layer }
}

describe('first harness probe batch', () => {
  it.effect('lists the detected harnesses at once and probes them after the delay', () => {
    const { probes, layer } = countingSnapshot()
    return Effect.gen(function* () {
      const snapshot = yield* HarnessSnapshot
      expect((yield* snapshot.list()).map(row => row.status)).toEqual(['pending'])
      yield* TestClock.adjust('4 seconds')
      expect(probes.started).toBe(0)
      yield* TestClock.adjust('1 second')
      expect(probes.started).toBe(1)
      expect((yield* snapshot.current()).map(row => row.status)).toEqual(['ready'])
    }).pipe(Effect.provide(layer))
  })

  it.effect('probes at once on a refresh inside the delay, and only once', () => {
    const { probes, layer } = countingSnapshot()
    return Effect.gen(function* () {
      const snapshot = yield* HarnessSnapshot
      yield* snapshot.list()
      yield* snapshot.refresh()
      yield* TestClock.adjust(0)
      expect(probes.started).toBe(1)
      yield* TestClock.adjust('1 minute')
      expect(probes.started).toBe(1)
    }).pipe(Effect.provide(layer))
  })

  it.effect('probes at once when a refresh joins the automatic detection in flight', () => {
    const { probes, layer } = countingSnapshot(Effect.delay(Effect.succeed([claude]), '1 second'))
    return Effect.gen(function* () {
      const snapshot = yield* HarnessSnapshot
      yield* Effect.forkChild(snapshot.list(), { startImmediately: true })
      yield* Effect.forkChild(snapshot.refresh(), { startImmediately: true })
      yield* TestClock.adjust('1 second')
      expect(probes.started).toBe(1)
    }).pipe(Effect.provide(layer))
  })
})
