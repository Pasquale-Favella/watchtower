import { RegistryContext } from '@effect/atom-react'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { RpcClientDefect, RpcClientError } from 'effect/rpc/RpcClientError'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { RemoteBoundary, RemoteNotice } from '../src/renderer/components/blocks/RemoteBoundary.js'
import { isolatedCommand } from '../src/renderer/platform/atoms/rpc-command.js'
import { createRpcQuerySlot, GENERATION_LIMIT } from '../src/renderer/platform/atoms/rpc-query.js'
import { remoteOf, resultErrorMessage, useRemote } from '../src/renderer/platform/hooks/use-remote-query.js'
import { type Remote, remoteData, remoteNonNull } from '../src/renderer/platform/lib/remote.js'

const disconnected = () =>
  new RpcClientError({ reason: new RpcClientDefect({ message: 'RPC port disconnected', cause: new Error('closed') }) })

/** Every request answers at once. */
function syncSlot() {
  const built: string[] = []
  const slot = createRpcQuerySlot<string, string, never>({
    key: request => request,
    query: request => {
      built.push(request)
      return Atom.make(AsyncResult.success(`value:${request}`))
    },
  })
  return { slot, built }
}

function render(registry: AtomRegistry.AtomRegistry, element: ReactElement): string {
  return renderToStaticMarkup(createElement(RegistryContext.Provider, { value: registry }, element))
}

describe('Remote', () => {
  it.effect('folds every AsyncResult state into one tag', () =>
    Effect.sync(() => {
      expect(remoteOf(AsyncResult.initial())).toEqual({ _tag: 'Loading' })
      expect(remoteOf(AsyncResult.initial(true))).toEqual({ _tag: 'Loading' })
      expect(remoteOf(AsyncResult.success('a'))).toEqual({
        _tag: 'Ready',
        data: 'a',
        refreshing: false,
        staleError: null,
      })
      expect(remoteOf(AsyncResult.success('a', { waiting: true }))).toMatchObject({ _tag: 'Ready', refreshing: true })
      expect(remoteOf(AsyncResult.fail(new Error('boom')))).toEqual({
        _tag: 'Failed',
        error: { kind: 'failed', message: 'boom' },
      })
      expect(remoteOf(AsyncResult.fail('not an error'))).toEqual({
        _tag: 'Failed',
        error: { kind: 'failed', message: 'Unable to load data. Try again.' },
      })
      const stale = AsyncResult.fail(disconnected(), { previousSuccess: Option.some(AsyncResult.success('old')) })
      expect(remoteOf(stale)).toEqual({
        _tag: 'Ready',
        data: 'old',
        refreshing: false,
        staleError: { kind: 'disconnected', message: 'Application connection unavailable. Reconnecting.' },
      })
    }),
  )

  it.effect('reads a ready null payload as loading, or as failed when the read carried an error', () =>
    Effect.sync(() => {
      const missing = { kind: 'failed', message: 'Not found.' } as const
      const stale = { kind: 'disconnected', message: 'Reconnecting.' } as const
      const ready = (data: string | null, staleError: typeof stale | null = null): Remote<string | null> => ({
        _tag: 'Ready',
        data,
        refreshing: false,
        staleError,
      })
      expect(remoteNonNull(ready(null))).toEqual({ _tag: 'Loading' })
      expect(remoteNonNull(ready(null), missing)).toEqual({ _tag: 'Failed', error: missing })
      expect(remoteNonNull(ready(null, stale), missing)).toEqual({ _tag: 'Failed', error: stale })
      expect(remoteNonNull(ready('a', stale))).toEqual(ready('a', stale))
      expect(remoteNonNull({ _tag: 'Loading' })).toEqual({ _tag: 'Loading' })
    }),
  )

  it.effect('reads the displayable error message of a result, a failed refresh included', () =>
    Effect.sync(() => {
      expect(resultErrorMessage(AsyncResult.initial())).toBeNull()
      expect(resultErrorMessage(AsyncResult.success(1))).toBeNull()
      expect(resultErrorMessage(AsyncResult.fail(new Error('boom')))).toBe('boom')
      expect(
        resultErrorMessage(AsyncResult.fail(disconnected(), { previousSuccess: Option.some(AsyncResult.success(2)) })),
      ).toBe('Application connection unavailable. Reconnecting.')
    }),
  )
})

describe('useRemote', () => {
  function Probe({ slot, request }: { slot: ReturnType<typeof syncSlot>['slot']; request: string | null }) {
    const remote = useRemote(slot, request)
    return createElement('p', null, `${remote._tag}:${remoteData(remote) ?? ''}`)
  }

  it.effect('renders a new request on its first render, before the slot has selected it', () =>
    Effect.sync(() => {
      const { slot } = syncSlot()
      const registry = AtomRegistry.make()
      registry.set(slot.requestAtom, 'A')
      // Static rendering runs no effects, so this is the first render after a scope change.
      expect(render(registry, createElement(Probe, { slot, request: 'B' }))).toBe('<p>Ready:value:B</p>')
      expect(render(registry, createElement(Probe, { slot, request: null }))).toBe('<p>Loading:</p>')
      registry.dispose()
    }),
  )

  it.effect('prefers the slot selection for the same request, so a seeded or restarted result shows', () =>
    Effect.sync(() => {
      const { slot } = syncSlot()
      const registry = AtomRegistry.make({
        initialValues: [
          [slot.requestAtom, 'A'],
          [slot.resultAtom, AsyncResult.success('seeded')],
        ],
      })
      expect(render(registry, createElement(Probe, { slot, request: 'A' }))).toBe('<p>Ready:seeded</p>')
      registry.dispose()
    }),
  )

  it.effect('reads one member per request key: selecting a rendered request does not query again', () =>
    Effect.sync(() => {
      const { slot, built } = syncSlot()
      const registry = AtomRegistry.make()
      const unmount = registry.mount(slot.resultFor('A'))
      expect(slot.resultFor('A')).toBe(slot.resultFor('A'))
      registry.set(slot.requestAtom, 'A')
      expect(registry.get(slot.resultAtom)).toMatchObject({ _tag: 'Success', value: 'value:A' })
      expect(built).toEqual(['A'])

      // Leaving a key retires its member: coming back reads fresh.
      registry.set(slot.requestAtom, 'B')
      registry.set(slot.requestAtom, 'A')
      expect(built).toEqual(['A', 'B', 'A'])
      unmount()
      registry.dispose()
    }),
  )

  it.effect('never reattaches a key to an old member once its generation is evicted', () =>
    Effect.sync(() => {
      const { slot, built } = syncSlot()
      const registry = AtomRegistry.make()
      // The mounted reader keeps A's first member alive for the whole test.
      const unmount = registry.mount(slot.resultFor('A'))
      registry.set(slot.requestAtom, 'A')
      expect(built).toEqual(['A'])

      // Leave more keys than the slot remembers, so A's generation is evicted.
      for (let index = 0; index <= GENERATION_LIMIT; index++) registry.set(slot.requestAtom, `key-${index}`)
      registry.set(slot.requestAtom, 'A')

      expect(built.filter(request => request === 'A')).toHaveLength(2)
      expect(built.at(-1)).toBe('A')
      expect(registry.get(slot.resultAtom)).toMatchObject({ _tag: 'Success', value: 'value:A' })
      unmount()
      registry.dispose()
    }),
  )
})

describe('isolatedCommand', () => {
  it.effect('resolves each run with its own value and counts the runs in flight', () =>
    Effect.gen(function* () {
      const command = isolatedCommand(() =>
        Atom.fn((input: { readonly value: string; readonly gate: Deferred.Deferred<boolean> }) =>
          Effect.as(Deferred.await(input.gate), input.value),
        ),
      )
      const registry = AtomRegistry.make()
      const firstGate = yield* Deferred.make<boolean>()
      const secondGate = yield* Deferred.make<boolean>()
      const first = command.run(registry, { value: 'first', gate: firstGate })
      const second = command.run(registry, { value: 'second', gate: secondGate })
      expect(registry.get(command.inFlightAtom)).toBe(2)

      yield* Deferred.succeed(secondGate, true)
      expect(yield* Effect.promise(() => second)).toBe('second')
      expect(registry.get(command.inFlightAtom)).toBe(1)
      yield* Deferred.succeed(firstGate, true)
      expect(yield* Effect.promise(() => first)).toBe('first')
      expect(registry.get(command.inFlightAtom)).toBe(0)
      registry.dispose()
    }),
  )
})

describe('RemoteBoundary', () => {
  const boundary = (remote: Remote<string>, onRetry?: () => void) =>
    renderToStaticMarkup(
      createElement(RemoteBoundary<string>, {
        remote,
        loadingLabel: 'Loading chats…',
        ...(onRetry && { onRetry }),
        children: (data: string, refreshing: boolean) => createElement('span', null, `${data}${refreshing ? '…' : ''}`),
      }),
    )

  it.effect('renders loading, failure, data and a stale refresh the same way everywhere', () =>
    Effect.sync(() => {
      expect(boundary({ _tag: 'Loading' })).toContain('Loading chats…')
      const failed = boundary({ _tag: 'Failed', error: { kind: 'failed', message: 'boom' } })
      expect(failed).toContain('role="alert"')
      expect(failed).toContain('boom')
      expect(boundary({ _tag: 'Ready', data: 'chats', refreshing: true, staleError: null })).toBe('<span>chats…</span>')
      const stale = boundary({
        _tag: 'Ready',
        data: 'chats',
        refreshing: false,
        staleError: { kind: 'disconnected', message: 'Reconnecting.' },
      })
      expect(stale).toContain('Refresh failed: Reconnecting.')
      expect(stale).toContain('<span>chats</span>')
    }),
  )

  it.effect('offers to try again only when the reader can, and not for a damaged ledger', () =>
    Effect.sync(() => {
      const failed: Remote<string> = { _tag: 'Failed', error: { kind: 'failed', message: 'boom' } }
      const retry = () => undefined
      expect(boundary(failed)).not.toContain('Try again')
      expect(boundary(failed, retry)).toContain('Try again')
      expect(boundary({ _tag: 'Failed', error: { kind: 'ledger-unavailable', message: 'boom' } }, retry)).not.toContain(
        'boom',
      )
    }),
  )
})

describe('RemoteNotice', () => {
  const notice = (remote: Remote<string>) => renderToStaticMarkup(createElement(RemoteNotice, { remote }))

  it.effect('shows a blocking error before data, a refresh notice beside stale data, and nothing otherwise', () =>
    Effect.sync(() => {
      expect(notice({ _tag: 'Loading' })).toBe('')
      expect(notice({ _tag: 'Ready', data: 'a', refreshing: false, staleError: null })).toBe('')
      const failed = notice({ _tag: 'Failed', error: { kind: 'failed', message: 'boom' } })
      expect(failed).toContain('role="alert"')
      expect(failed).toContain('boom')
      const stale = notice({
        _tag: 'Ready',
        data: 'a',
        refreshing: false,
        staleError: { kind: 'disconnected', message: 'Reconnecting.' },
      })
      expect(stale).toContain('role="status"')
      expect(stale).toContain('Refresh failed: Reconnecting.')
      expect(stale).not.toContain('role="alert"')
    }),
  )
})
