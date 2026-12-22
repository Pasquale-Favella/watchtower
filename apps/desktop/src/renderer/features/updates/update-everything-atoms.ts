import type { HarnessKind } from '@watchtower/shared/schemas/harness-settings'
import * as Effect from 'effect/Effect'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import * as Stream from 'effect/Stream'

import { updateHarnessEffect } from '@/renderer/features/harnesses/public'
import {
  RESTART_DELAY_MS,
  startRun,
  summarizeHarnessUpdates,
  type UpdateEverythingPlan,
  type UpdateEverythingRun,
  type UpdateSelection,
} from '@/renderer/features/updates/update-everything'
import { downloadUpdateAtom, installUpdateAtom, updatesMachineAtom } from '@/renderer/features/updates/updates-atoms'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'

/** The "Update everything" run in flight (or waiting for a restart decision); null when none is running. */
export const updateEverythingRunAtom = Atom.keepAlive(Atom.make<UpdateEverythingRun | null>(null))

export interface UpdateEverythingRequest {
  readonly selection: UpdateSelection
  readonly plan: UpdateEverythingPlan
  /** Display names by kind, for failure lines. */
  readonly names: Partial<Record<HarnessKind, string>>
}

export type UpdateEverythingResult =
  { readonly ok: true; readonly run: UpdateEverythingRun } | { readonly ok: false; readonly message: string }

const patchRun = (
  registry: AtomRegistry.AtomRegistry,
  change: Partial<UpdateEverythingRun>,
): UpdateEverythingRun | null => {
  const current = registry.get(updateEverythingRunAtom)
  if (current === null) return null
  const next = { ...current, ...change }
  registry.set(updateEverythingRunAtom, next)
  return next
}

const appPhase = (registry: AtomRegistry.AtomRegistry): string | undefined => {
  const machine = registry.get(updatesMachineAtom)
  return 'status' in machine ? machine.status.phase : undefined
}

/**
 * Harnesses first (in parallel, each its own `harnessMaintenance:update` call), then the app download and a
 * short user-cancellable countdown before the install. A failed Harness never blocks the app step.
 */
export const startUpdateEverythingAtom = ApplicationClient.runtime.fn<UpdateEverythingRequest>()((request, get) =>
  Effect.gen(function* () {
    const registry = get.registry
    const existing = registry.get(updateEverythingRunAtom)
    if (existing !== null && existing.phase !== 'done') {
      return { ok: false, message: 'An update is already running.' } satisfies UpdateEverythingResult
    }
    const started = startRun(request.selection, request.plan)
    registry.set(updateEverythingRunAtom, started)

    const outcomes = yield* Effect.forEach(
      started.kinds,
      kind => updateHarnessEffect(registry, kind).pipe(Effect.map(result => ({ kind, result }))),
      { concurrency: 'unbounded' },
    )
    const { failures, updated } = summarizeHarnessUpdates(outcomes, request.names)
    patchRun(registry, { phase: 'downloading', failures, updated })

    if (!started.includeApp) {
      const finished = patchRun(registry, { phase: 'done' })
      return { ok: true, run: finished ?? started } satisfies UpdateEverythingResult
    }

    // A download already running in the background is waited for; one that fails is tried again below.
    yield* get.stream(updatesMachineAtom).pipe(
      Stream.filter(() => appPhase(registry) !== 'downloading'),
      Stream.runHead,
    )
    if (appPhase(registry) === 'available') yield* get.setResult(downloadUpdateAtom, undefined)
    if (appPhase(registry) !== 'ready') {
      failures.push('Watchtower: the update did not finish downloading.')
      const finished = patchRun(registry, { phase: 'done', failures })
      return { ok: true, run: finished ?? started } satisfies UpdateEverythingResult
    }

    patchRun(registry, { phase: 'countdown', restartAt: Date.now() + RESTART_DELAY_MS })
    yield* Effect.sleep(RESTART_DELAY_MS)
    if (registry.get(updateEverythingRunAtom)?.phase !== 'countdown') {
      const current = registry.get(updateEverythingRunAtom)
      return { ok: true, run: current ?? started } satisfies UpdateEverythingResult
    }
    patchRun(registry, { phase: 'installing', restartAt: null })
    yield* get.setResult(installUpdateAtom, undefined)
    const finished = patchRun(registry, { phase: 'done' })
    return { ok: true, run: finished ?? started } satisfies UpdateEverythingResult
  }),
)

/** Cancels the countdown: the downloaded update waits until the user restarts from the Update button. */
export const postponeRestartAtom = Atom.writable(
  get => get(updateEverythingRunAtom),
  context => {
    const current = context.get(updateEverythingRunAtom)
    if (current?.phase !== 'countdown') return
    context.set(updateEverythingRunAtom, { ...current, phase: 'postponed', restartAt: null })
  },
)

/** Ends the run's restart wait once the user dismisses the notice or starts the install themselves. */
export const clearUpdateRunAtom = Atom.writable(
  get => get(updateEverythingRunAtom),
  context => {
    const current = context.get(updateEverythingRunAtom)
    if (current === null || current.phase === 'harnesses' || current.phase === 'downloading') return
    context.set(updateEverythingRunAtom, null)
  },
)

/** Installs right away, skipping the rest of the countdown. */
export const restartNowAtom = ApplicationClient.runtime.fn<undefined>()((_, get) =>
  Effect.gen(function* () {
    const registry = get.registry
    const current = registry.get(updateEverythingRunAtom)
    if (current?.phase === 'countdown' || current?.phase === 'postponed') {
      registry.set(updateEverythingRunAtom, { ...current, phase: 'installing', restartAt: null })
    }
    yield* get.setResult(installUpdateAtom, undefined)
    if (registry.get(updateEverythingRunAtom)?.phase === 'installing') registry.set(updateEverythingRunAtom, null)
  }),
)
