import { RegistryContext } from '@effect/atom-react'
import { LedgerRpcError } from '@watchtower/shared/rpc/ledger'
import {
  LEDGER_DAMAGED_MESSAGE,
  LEDGER_REBUILD_WARNING,
  type LedgerStatus,
  LedgerUnavailable,
} from '@watchtower/shared/schemas/ledger-status'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { DamagedLedgerState } from '../src/renderer/components/blocks/DamagedLedgerPanel.js'
import { RemoteBoundary, RemoteNotice } from '../src/renderer/components/blocks/RemoteBoundary.js'
import { ledgerOutageHoldsShellAtom, ledgerStatusAtom } from '../src/renderer/platform/atoms/ledger-status-atoms.js'
import { scanStateAtom } from '../src/renderer/platform/atoms/scan-atoms.js'
import { remoteErrorOf, remoteOf } from '../src/renderer/platform/hooks/use-remote-query.js'

const filename = 'C:\\Users\\someone\\AppData\\Roaming\\Watchtower\\ledger.db'
const damaged: LedgerStatus = { _tag: 'damaged', filename, reason: 'corrupt' }

const state = (status: LedgerStatus | null, extra: { rebuildPending?: boolean; rebuildError?: string | null } = {}) =>
  renderToStaticMarkup(
    createElement(DamagedLedgerState, {
      status,
      rebuildPending: extra.rebuildPending ?? false,
      rebuildError: extra.rebuildError ?? null,
      onRebuild: () => undefined,
      onReveal: () => undefined,
    }),
  )

function render(registry: AtomRegistry.AtomRegistry, element: ReactElement): string {
  return renderToStaticMarkup(createElement(RegistryContext.Provider, { value: registry }, element))
}

describe('a ledger read refused while the ledger is unavailable', () => {
  it.effect('folds into its own remote error kind, not a generic failure', () =>
    Effect.sync(() => {
      expect(remoteErrorOf(LedgerUnavailable.of('damaged'))).toEqual({
        kind: 'ledger-unavailable',
        message: LEDGER_DAMAGED_MESSAGE,
      })
      expect(remoteOf(AsyncResult.fail(LedgerUnavailable.of('rebuilding')))).toMatchObject({
        _tag: 'Failed',
        error: { kind: 'ledger-unavailable' },
      })
      expect(LedgerRpcError.of('not-damaged')).toMatchObject({ code: 'not-damaged' })
    }),
  )

  it.effect('renders the damaged-ledger state in RemoteBoundary and RemoteNotice instead of the error panel', () =>
    Effect.sync(() => {
      const registry = AtomRegistry.make()
      registry.set(ledgerStatusAtom, damaged)
      const failed = { _tag: 'Failed', error: remoteErrorOf(LedgerUnavailable.of('damaged')) } as const
      const boundary = render(
        registry,
        createElement(RemoteBoundary<string>, {
          remote: failed,
          loadingLabel: 'Loading overview',
          children: () => 'data',
        }),
      )
      expect(boundary).toContain('data-slot="damaged-ledger"')
      expect(boundary).toContain('Damaged ledger')
      expect(boundary).toContain(filename)
      const stale = { _tag: 'Ready', data: 'old', refreshing: false, staleError: failed.error } as const
      expect(render(registry, createElement(RemoteNotice, { remote: stale }))).toContain('data-slot="damaged-ledger"')
      registry.dispose()
    }),
  )
})

describe('DamagedLedgerState', () => {
  it.effect('names the problem and the file, and offers the rebuild and the folder', () =>
    Effect.sync(() => {
      const html = state(damaged)
      expect(html).toContain('role="alert"')
      expect(html).toContain('Damaged ledger')
      expect(html).toContain(LEDGER_DAMAGED_MESSAGE)
      expect(html).toContain(filename)
      expect(html).toContain('Rebuild from sessions')
      expect(html).toContain('Open folder')
      // The confirmation (with the ledger-only data warning) opens on demand.
      expect(html).not.toContain(LEDGER_REBUILD_WARNING)
      expect(state({ ...damaged, reason: 'rebuild-failed' }, { rebuildError: 'The rebuild failed.' })).toContain(
        'The rebuild failed.',
      )
    }),
  )

  it.effect('shows the rebuild in progress without the actions', () =>
    Effect.sync(() => {
      for (const html of [state({ _tag: 'rebuilding', filename }), state(damaged, { rebuildPending: true })]) {
        expect(html).toContain('Rebuilding the ledger')
        expect(html).toContain('aria-busy="true"')
        expect(html).not.toContain('Rebuild from sessions')
        expect(html).not.toContain('Open folder')
      }
    }),
  )
})

describe('ledgerOutageHoldsShellAtom', () => {
  it.effect('opens the shell during an outage and keeps it open through the rescan after a rebuild', () =>
    Effect.sync(() => {
      const registry = AtomRegistry.make()
      expect(registry.get(ledgerOutageHoldsShellAtom)).toBe(false)
      registry.set(ledgerStatusAtom, { _tag: 'ready' })
      expect(registry.get(ledgerOutageHoldsShellAtom)).toBe(false)
      registry.set(ledgerStatusAtom, damaged)
      expect(registry.get(ledgerOutageHoldsShellAtom)).toBe(true)
      registry.set(ledgerStatusAtom, { _tag: 'rebuilding', filename })
      registry.set(ledgerStatusAtom, { _tag: 'ready' })
      expect(registry.get(ledgerOutageHoldsShellAtom)).toBe(true)
      registry.set(scanStateAtom, { ...registry.get(scanStateAtom), hydrated: true })
      expect(registry.get(ledgerOutageHoldsShellAtom)).toBe(false)
      registry.dispose()
    }),
  )
})
