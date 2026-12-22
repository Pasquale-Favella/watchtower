import type { UpdateStatus } from '@watchtower/shared/schemas/updates'
import * as Effect from 'effect/Effect'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { UpdateEverythingPlan } from '@/renderer/features/updates/update-everything.js'
import {
  startUpdateEverythingAtom,
  updateEverythingRunAtom,
} from '@/renderer/features/updates/update-everything-atoms.js'
import { updateStatusChangedAtom } from '@/renderer/features/updates/updates-atoms.js'

const rpc = vi.hoisted(() => ({ downloadUpdate: vi.fn() }))
vi.mock('@/renderer/platform/lib/application-rpc', async () => {
  const Atom = await import('effect/reactivity/Atom')
  const { makeSettingsRpcTestClient } = await import('./settings-rpc-test-helper.js')
  const unexpectedWorkerCall = () => Promise.reject(new Error('Unexpected worker operation'))
  return { ApplicationClient: makeSettingsRpcTestClient(Atom.context(), unexpectedWorkerCall, rpc) }
})

const status = (phase: UpdateStatus['phase'], revision: number, message: string | null = null): UpdateStatus => ({
  revision,
  phase,
  currentVersion: '0.2.6',
  latestVersion: '0.3.0',
  updateAvailable: true,
  tag: 'v0.3.0',
  installSupported: true,
  progress: null,
  message,
  releaseName: null,
  releaseNotes: null,
  releaseDate: null,
  checkedAt: null,
})
const plan: UpdateEverythingPlan = { app: { version: '0.3.0', phase: 'downloading' }, harnesses: [], manual: [] }

describe('Update everything during a background download', () => {
  let registry: AtomRegistry.AtomRegistry
  const runPhase = () => registry.get(updateEverythingRunAtom)?.phase

  beforeEach(() => {
    rpc.downloadUpdate.mockReset()
    registry = AtomRegistry.make()
    registry.mount(startUpdateEverythingAtom)
    registry.set(updateStatusChangedAtom, status('downloading', 1))
    registry.set(startUpdateEverythingAtom, { selection: { app: true, kinds: [] }, plan, names: {} })
  })
  afterEach(() => registry.dispose())

  it('waits for the download instead of failing or starting another', async () => {
    await vi.waitFor(() => expect(runPhase()).toBe('downloading'))
    registry.set(updateStatusChangedAtom, status('ready', 2))
    await vi.waitFor(() => expect(runPhase()).toBe('countdown'))
    expect(registry.get(updateEverythingRunAtom)?.failures).toEqual([])
    expect(rpc.downloadUpdate).not.toHaveBeenCalled()
  })

  it('tries the download itself when the background one fails', async () => {
    rpc.downloadUpdate.mockReturnValue(Effect.succeed(status('ready', 3)))
    await vi.waitFor(() => expect(runPhase()).toBe('downloading'))
    registry.set(updateStatusChangedAtom, status('available', 2, 'The download failed.'))
    await vi.waitFor(() => expect(runPhase()).toBe('countdown'))
    expect(rpc.downloadUpdate).toHaveBeenCalledTimes(1)
  })
})
