import { HarnessMaintenanceRpcGroup } from '@watchtower/shared/rpc/harness-maintenance'
import type { HarnessMaintenanceRow } from '@watchtower/shared/schemas/harness-maintenance'
import type { HarnessKind, HarnessSettingsView } from '@watchtower/shared/schemas/harness-settings'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import * as AtomRpc from 'effect/reactivity/AtomRpc'
import * as RpcTest from 'effect/rpc/RpcTest'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createHarnessMaintenanceAtoms } from '@/renderer/features/harnesses/harness-maintenance-atoms.js'
import { mergeHarnessEntries, resolveSelectedInstanceId } from '@/renderer/features/harnesses/harness-state.js'
import {
  editEnvironmentDraftValue,
  environmentDraftsToInput,
  environmentToDrafts,
  isEnvironmentUnchanged,
  reconcileEnvironmentDrafts,
  setDraftSensitive,
} from '@/renderer/features/settings/harness-environment-drafts.js'
import {
  createSerialSettingsWriter,
  WRITE_TARGET_MISSING_MESSAGE,
  WRITE_TIMEOUT_MESSAGE,
} from '@/renderer/features/settings/harness-pane-hooks.js'
import { consumeProvidersFocus, providersFocusAtom } from '@/renderer/features/updates/harness-update-notice-atoms.js'
import { summarizeHarnessUpdates } from '@/renderer/features/updates/update-everything.js'
import { createFavoriteToggler } from '@/renderer/features/workspace/model-picker/harness-preferences-hooks.js'
import { runIsolatedCommand } from '@/renderer/platform/atoms/rpc-command.js'
import type { ApplicationClient } from '@/renderer/platform/lib/application-rpc.js'

const maintenanceRow = (kind: HarnessKind, message: string): HarnessMaintenanceRow => ({
  instanceId: kind,
  driver: kind,
  advisory: {
    status: 'current',
    ownership: 'npm',
    currentVersion: '1.1.0',
    latestVersion: '1.1.0',
    updateCommand: null,
    canUpdate: true,
  },
  updateState: { status: 'succeeded', startedAt: null, finishedAt: null, message, outputTail: null },
  checkedAt: null,
})

describe('concurrent Harness commands', () => {
  /** A maintenance client whose update of each kind finishes when the test says so. */
  function fixture() {
    const finish = new Map<HarnessKind, () => void>()
    const handlers = HarnessMaintenanceRpcGroup.toLayer(
      HarnessMaintenanceRpcGroup.of({
        'harnessMaintenance:list': () => Effect.succeed([]),
        'harnessMaintenance:check': () => Effect.succeed([]),
        'harnessMaintenance:update': ({ instanceId }) =>
          Effect.callback<HarnessMaintenanceRow>(resume => {
            const kind = instanceId as HarnessKind
            finish.set(kind, () => resume(Effect.succeed(maintenanceRow(kind, `updated ${kind}`))))
          }),
      }),
    )
    const runtime = Atom.context()
    const client = AtomRpc.Service<object>()('test/HarnessMaintenanceRpc', {
      group: HarnessMaintenanceRpcGroup,
      protocol: Layer.empty,
      runtime,
      makeEffect: RpcTest.makeClient(HarnessMaintenanceRpcGroup, { flatten: true }).pipe(Effect.provide(handlers)),
    })
    return { atoms: createHarnessMaintenanceAtoms(client as unknown as typeof ApplicationClient), finish }
  }
  const settle = async (read: () => boolean) => {
    const deadline = Date.now() + 2000
    while (!read() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 0))
    expect(read()).toBe(true)
  }

  it('resolves each kind updating at the same time with its own result', async () => {
    const registry = AtomRegistry.make()
    const { atoms, finish } = fixture()
    const claude = atoms.updateHarness(registry, { instanceId: 'claude' })
    const codex = atoms.updateHarness(registry, { instanceId: 'codex' })
    await settle(() => finish.has('claude') && finish.has('codex'))
    // Finish out of order: the later request returns first.
    finish.get('codex')?.()
    finish.get('claude')?.()
    const [claudeResult, codexResult] = await Promise.all([claude, codex])
    expect(claudeResult.ok && claudeResult.row).toMatchObject({
      instanceId: 'claude',
      updateState: { message: 'updated claude' },
    })
    expect(codexResult.ok && codexResult.row).toMatchObject({
      instanceId: 'codex',
      updateState: { message: 'updated codex' },
    })
    registry.dispose()
  })

  it('resolves overlapping runs of one command with their own results', async () => {
    const registry = AtomRegistry.make()
    const release = new Map<string, () => void>()
    const command = () =>
      Atom.fn((arg: string) =>
        Effect.callback<string>(resume => {
          release.set(arg, () => resume(Effect.succeed(`result:${arg}`)))
        }),
      )
    const first = runIsolatedCommand(registry, command, 'a')
    const second = runIsolatedCommand(registry, command, 'b')
    await settle(() => release.has('a') && release.has('b'))
    release.get('b')?.()
    release.get('a')?.()
    expect(await Promise.all([first, second])).toEqual(['result:a', 'result:b'])
    registry.dispose()
  })

  it('reports each failed update by name and counts a failed row as a failure', () => {
    const failedRow: HarnessMaintenanceRow = {
      ...maintenanceRow('codex', 'x'),
      updateState: { status: 'failed', startedAt: null, finishedAt: null, message: 'npm exited 1.', outputTail: null },
    }
    expect(
      summarizeHarnessUpdates(
        [
          { kind: 'claude', result: { ok: true, row: maintenanceRow('claude', 'ok') } },
          { kind: 'codex', result: { ok: true, row: failedRow } },
          { kind: 'gemini', result: { ok: false, message: 'Busy.' } },
        ],
        { claude: 'Claude Code' },
      ),
    ).toEqual({ failures: ['Codex: npm exited 1.', 'Gemini CLI: Busy.'], updated: ['claude'] })
  })
})

describe('serial settings writes', () => {
  const view = (displayName?: string): HarnessSettingsView => ({
    automaticUpdateChecks: true,
    encryptionAvailable: true,
    instances: { claude: displayName === undefined ? { driver: 'claude' } : { driver: 'claude', displayName } },
  })

  it('runs writes one at a time and starts each from what the previous one left', async () => {
    const seen: Array<string | undefined> = []
    const releases: Array<() => void> = []
    const writer = createSerialSettingsWriter(
      mutation =>
        new Promise(resolve => {
          const name = mutation._tag === 'set-identity' ? (mutation.displayName ?? undefined) : undefined
          releases.push(() => resolve({ ok: true, settings: view(name) }))
        }),
      view(),
    )
    const first = writer.write({ _tag: 'set-identity', instanceId: 'claude', displayName: 'Work', accentColor: null })
    const second = writer.write(settings => {
      seen.push(settings?.instances['claude']?.displayName)
      return { _tag: 'set-enabled', instanceId: 'claude', enabled: false }
    })
    await Promise.resolve()
    // The second write has not started: the first is still in flight.
    expect(releases).toHaveLength(1)
    expect(seen).toEqual([])
    releases[0]?.()
    await first
    await vi.waitFor(() => expect(releases).toHaveLength(2))
    expect(seen).toEqual(['Work'])
    releases[1]?.()
    expect((await second).ok).toBe(true)
  })

  it('fails a write whose builder finds its instance gone', async () => {
    const update = vi.fn(async () => ({ ok: true as const, settings: view() }))
    const writer = createSerialSettingsWriter(update, view())
    expect(await writer.write(() => null)).toEqual({ ok: false, message: WRITE_TARGET_MISSING_MESSAGE })
    expect(update).not.toHaveBeenCalled()
  })

  it('gives up on a write that never settles and lets the next one run', async () => {
    vi.useFakeTimers()
    try {
      const update = vi
        .fn<(mutation: unknown) => Promise<{ ok: true; settings: HarnessSettingsView }>>()
        .mockImplementationOnce(() => new Promise(() => undefined))
        .mockResolvedValueOnce({ ok: true, settings: view('After') })
      const writer = createSerialSettingsWriter(update, view(), 1000)
      const stuck = writer.write({ _tag: 'set-enabled', instanceId: 'claude', enabled: false })
      const next = writer.write({ _tag: 'set-enabled', instanceId: 'claude', enabled: true })
      await vi.advanceTimersByTimeAsync(1000)
      expect(await stuck).toEqual({ ok: false, message: WRITE_TIMEOUT_MESSAGE })
      expect((await next).ok).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('follows the saved view only while nothing is pending and skips a write the builder declines', async () => {
    const update = vi.fn(async () => ({ ok: true as const, settings: view('Sent') }))
    const writer = createSerialSettingsWriter(update, null)
    expect(await writer.write(() => null)).toEqual({ ok: false, message: 'Settings are not loaded yet.' })
    writer.sync(view('Saved'))
    const seen: Array<string | undefined> = []
    await writer.write(settings => {
      seen.push(settings?.instances['claude']?.displayName)
      return null
    })
    expect(seen).toEqual(['Saved'])
    expect(update).not.toHaveBeenCalled()
  })

  it('keeps going after a failed write and resolves it with its own failure', async () => {
    const update = vi
      .fn<
        (mutation: unknown) => Promise<{ ok: false; message: string } | { ok: true; settings: HarnessSettingsView }>
      >()
      .mockResolvedValueOnce({ ok: false, message: 'Busy.' })
      .mockResolvedValueOnce({ ok: true, settings: view('After') })
    const writer = createSerialSettingsWriter(update, view())
    const failed = writer.write({ _tag: 'set-enabled', instanceId: 'claude', enabled: false })
    const next = writer.write({ _tag: 'set-enabled', instanceId: 'claude', enabled: true })
    expect(await failed).toEqual({ ok: false, message: 'Busy.' })
    expect((await next).ok).toBe(true)
  })
})

describe('stored secrets in the environment editor', () => {
  const saved = [{ name: 'SECRET', sensitive: true as const, value: { redacted: true as const } }]
  const secret = () => {
    const [draft] = environmentToDrafts(saved)
    if (!draft) throw new Error('missing draft')
    return draft
  }

  it('does not overwrite a stored secret with an empty plain variable when it is un-marked and the row blurs', () => {
    const unmarked = setDraftSensitive(secret(), false)
    expect(environmentDraftsToInput([unmarked])).toEqual({ ok: false, message: 'Enter a value for SECRET.' })
  })

  it('accepts the plain value once it is typed', () => {
    const typed = editEnvironmentDraftValue(setDraftSensitive(secret(), false), 'now-visible')
    expect(environmentDraftsToInput([typed])).toEqual({
      ok: true,
      environment: [{ name: 'SECRET', sensitive: false, value: 'now-visible' }],
    })
  })

  it('keeps the stored secret when the switch is turned back on before anything was typed', () => {
    const restored = setDraftSensitive(setDraftSensitive(secret(), false), true)
    expect(restored).toMatchObject({ sensitive: true, stored: true })
    const result = environmentDraftsToInput([restored])
    expect(result).toEqual({ ok: true, environment: [{ name: 'SECRET', sensitive: true, value: { redacted: true } }] })
    if (result.ok) expect(isEnvironmentUnchanged(result.environment, saved)).toBe(true)
  })
})

describe('environment drafts across a refetch', () => {
  const plain = (id: string, name: string, value: string) => ({
    id,
    name,
    value,
    sensitive: false,
    stored: false,
    savedName: null,
  })

  it('keeps an unsaved edit of an existing variable when the stored view changes', () => {
    const current = [plain('env:A', 'A', '1'), plain('env:B', 'B', 'typed but not saved')]
    const next = reconcileEnvironmentDrafts(current, [
      { name: 'A', sensitive: false, value: '1' },
      { name: 'B', sensitive: false, value: 'old' },
    ])
    expect(next.map(draft => [draft.name, draft.value])).toEqual([
      ['A', '1'],
      ['B', 'typed but not saved'],
    ])
  })

  it('keeps an unsaved rename in place instead of listing the old name beside it', () => {
    const current = [plain('env:A', 'A2', '1')]
    const next = reconcileEnvironmentDrafts(current, [{ name: 'A', sensitive: false, value: '1' }])
    expect(next.map(draft => draft.name)).toEqual(['A2'])
  })

  it('drops an untouched row whose stored variable went away (Reset) but keeps an edited one', () => {
    const previous = [
      { name: 'A', sensitive: false as const, value: '1' },
      { name: 'B', sensitive: false as const, value: 'old' },
    ]
    const current = [plain('env:A', 'A', '1'), plain('env:B', 'B', 'edited')]
    expect(reconcileEnvironmentDrafts(current, [], [], previous).map(draft => draft.name)).toEqual(['B'])
  })

  it('shows a saved secret as stored again once what was sent is saved and untouched since', () => {
    const typedSecret = { ...plain('env:S', 'S', 'hunter2'), sensitive: true }
    const saved = [{ name: 'S', sensitive: true as const, value: { redacted: true as const } }]
    expect(reconcileEnvironmentDrafts([typedSecret], saved)[0]).toMatchObject({ value: 'hunter2', stored: false })
    expect(reconcileEnvironmentDrafts([typedSecret], saved, [typedSecret])[0]).toMatchObject({
      value: '',
      stored: true,
    })
  })
})

describe('Providers focus', () => {
  const settings: HarnessSettingsView = { automaticUpdateChecks: true, encryptionAvailable: true, instances: {} }
  const rows = ['claude', 'codex'].map(kind => ({
    instanceId: kind,
    kind,
    displayName: kind,
    status: 'ready' as const,
    auth: { status: 'configured' as const },
    version: '1.0.0',
    binaryPath: `/bin/${kind}`,
  }))

  it('selects the requested harness once and clears the request', () => {
    const registry = AtomRegistry.make()
    let selected: HarnessKind | null = null
    const select = (kind: HarnessKind) => {
      selected = kind
    }
    expect(consumeProvidersFocus(registry, select)).toBe(false)
    registry.set(providersFocusAtom, 'codex')
    expect(consumeProvidersFocus(registry, select)).toBe(true)
    expect(selected).toBe('codex')
    expect(registry.get(providersFocusAtom)).toBeNull()
    expect(consumeProvidersFocus(registry, select)).toBe(false)
    const entries = mergeHarnessEntries({ settings, rows, maintenance: null })
    expect(resolveSelectedInstanceId(selected, entries)).toBe('codex')
    registry.dispose()
  })
})

describe('Harness change events', () => {
  afterEach(() => vi.useRealTimers())

  it('coalesces a burst into one revision bump and one connection re-list', async () => {
    vi.useFakeTimers()
    const { HARNESS_RUNTIME_DEBOUNCE_MS, harnessRuntimeRevisionAtom, invalidateWorkspaceConnections } =
      await import('@/renderer/features/workspace/connections/connection-atoms.js')
    const { workspaceConnectionsQueryAtom } =
      await import('@/renderer/features/workspace/connections/connection-atoms.js')
    const registry = AtomRegistry.make()
    const refresh = vi.spyOn(registry, 'refresh').mockImplementation(() => undefined)
    const revisions: number[] = []
    const stop = registry.subscribe(harnessRuntimeRevisionAtom, value => revisions.push(value))

    for (let event = 0; event < 4; event += 1) {
      invalidateWorkspaceConnections(registry)
      vi.advanceTimersByTime(HARNESS_RUNTIME_DEBOUNCE_MS - 50)
    }
    expect(registry.get(harnessRuntimeRevisionAtom)).toBe(0)
    expect(refresh).not.toHaveBeenCalled()

    vi.advanceTimersByTime(50)
    expect(registry.get(harnessRuntimeRevisionAtom)).toBe(4)
    // Subscribers saw the one published bump (4 events, one value), never the counts in between.
    expect(revisions.filter(value => value > 0)).toEqual([4])
    expect(refresh).toHaveBeenCalledExactlyOnceWith(workspaceConnectionsQueryAtom)
    stop()
    registry.dispose()
  })
})

describe('favourite stars from the picker', () => {
  const view = (favorites: readonly string[]): HarnessSettingsView => ({
    automaticUpdateChecks: true,
    encryptionAvailable: true,
    instances: { claude: { driver: 'claude', config: { favoriteModels: [...favorites] } } },
  })

  it('writes one toggle after the other, each starting from the previous result', async () => {
    const current = view([])
    const sent: string[][] = []
    let inFlight = 0
    let overlapped = false
    const toggle = createFavoriteToggler({
      readView: () => current,
      write: async patch => {
        inFlight += 1
        overlapped ||= inFlight > 1
        if (patch._tag !== 'set-model-preferences') throw new Error('unexpected patch')
        sent.push([...patch.favorites])
        await new Promise(resolve => setTimeout(resolve, 5))
        inFlight -= 1
        return { ok: true, settings: view(patch.favorites) }
      },
    })
    const results = await Promise.all([toggle('claude', 'a'), toggle('claude', 'b'), toggle('claude', 'a')])
    expect(results.every(result => result.ok)).toBe(true)
    expect(overlapped).toBe(false)
    // The view never refetched in this test, so only the previous result can carry the earlier stars forward.
    expect(sent).toEqual([['a'], ['a', 'b'], ['b']])
  })

  it('stars a model of an extra instance under its own id', async () => {
    const current: HarnessSettingsView = {
      automaticUpdateChecks: true,
      encryptionAvailable: true,
      instances: {
        claude: { driver: 'claude', config: { favoriteModels: ['base'] } },
        claude_work: { driver: 'claude', config: { favoriteModels: ['mine'] } },
      },
    }
    const sent: Array<{ instanceId: string; favorites: readonly string[] }> = []
    const toggle = createFavoriteToggler({
      readView: () => current,
      write: patch => {
        if (patch._tag !== 'set-model-preferences') throw new Error('unexpected patch')
        sent.push({ instanceId: patch.instanceId, favorites: patch.favorites })
        return Promise.resolve({ ok: true as const, settings: current })
      },
    })
    await toggle('claude_work', 'extra')
    expect(sent).toEqual([{ instanceId: 'claude_work', favorites: ['mine', 'extra'] }])
  })

  it('keeps going after a failed write', async () => {
    const toggle = createFavoriteToggler({
      readView: () => view([]),
      write: patch =>
        Promise.resolve(
          patch._tag === 'set-model-preferences' && patch.favorites.includes('x')
            ? { ok: false as const, message: 'nope' }
            : { ok: true as const, settings: view([]) },
        ),
    })
    expect((await toggle('claude', 'x')).ok).toBe(false)
    expect((await toggle('claude', 'y')).ok).toBe(true)
  })
})
