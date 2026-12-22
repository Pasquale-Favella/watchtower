import { TerminalRpcError, TerminalRpcGroup } from '@watchtower/shared/rpc/terminal'
import type { TerminalTarget } from '@watchtower/shared/schemas/terminal'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import * as AtomRpc from 'effect/reactivity/AtomRpc'
import * as RpcTest from 'effect/rpc/RpcTest'
import * as Stream from 'effect/Stream'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import {
  subscribeTerminalSession,
  terminalSessionAtom,
  terminalSessionAtomKey,
} from '../src/renderer/features/workspace/terminal/terminal-atoms.js'
import type { TerminalSessionEvent } from '../src/renderer/features/workspace/terminal/terminal-storage.js'
import { TerminalPaneNotice } from '../src/renderer/features/workspace/terminal/TerminalPaneNotice.js'
import type { PaneView } from '../src/renderer/features/workspace/terminal/use-terminal-pane.js'

const server = vi.hoisted(() => ({ opens: 0 }))

/** A terminal server whose first open cannot start a shell. */
vi.mock('@/renderer/platform/lib/application-rpc.js', () => {
  const unexpected = () => Effect.die(new Error('Unexpected terminal request'))
  const snapshot = { status: 'running' as const, exitCode: null, cols: 120, rows: 30, sequence: 0, data: '' }
  const handlers = TerminalRpcGroup.toLayer({
    'terminal:open': ({ terminalId }) =>
      Effect.suspend(() => {
        server.opens += 1
        return server.opens === 1
          ? Effect.fail(TerminalRpcError.of('spawn-failed'))
          : Effect.succeed({ ...snapshot, terminalId })
      }),
    'terminal:attach': () => Stream.concat(Stream.make({ _tag: 'snapshot' as const, ...snapshot }), Stream.never),
    'terminal:write': unexpected,
    'terminal:resize': unexpected,
    'terminal:restart': unexpected,
    'terminal:close': unexpected,
    'terminal:list': unexpected,
    'terminal:adoptDraft': unexpected,
  })
  return {
    ApplicationProtocolLayer: Layer.empty,
    ApplicationClient: AtomRpc.Service<object>()('test/TerminalRpc', {
      group: TerminalRpcGroup,
      protocol: Layer.empty,
      runtime: Atom.context(),
      makeEffect: RpcTest.makeClient(TerminalRpcGroup, { flatten: true }).pipe(Effect.provide(handlers)),
    }),
  }
})

function render(view: Partial<PaneView>): string {
  return renderToStaticMarkup(
    createElement(TerminalPaneNotice, {
      view: { status: 'connecting', exitCode: null, message: null, attached: false, ...view },
      onRestart: () => undefined,
      onRetry: () => undefined,
    }),
  )
}

describe('terminal pane notice', () => {
  it('says the terminal is starting until its first snapshot', () => {
    const markup = render({})
    expect(markup).toContain('Starting…')
    expect(markup).toContain('role="status"')
    expect(markup).not.toContain('<button')
  })

  it('shows a failed first open in the pane body with Retry', () => {
    const markup = render({ status: 'failed', message: 'Terminal could not be started.' })
    expect(markup).toContain('data-slot="empty"')
    expect(markup).toContain('role="alert"')
    expect(markup).toContain('Terminal could not be started.')
    expect(markup).toContain('Retry')
    expect(markup).not.toContain('Restart')
  })

  it('keeps earlier output uncovered when an attached session fails', () => {
    const markup = render({ status: 'failed', message: 'Connection interrupted. Reconnecting.', attached: true })
    expect(markup).not.toContain('data-slot="empty"')
    expect(markup).toContain('Connection interrupted. Reconnecting.')
    expect(markup).toContain('Retry')
  })

  it('offers Restart for an exited session, with the reason a restart was rejected', () => {
    expect(render({ status: 'exited', exitCode: 3, attached: true })).toContain('[process exited] code 3')
    const rejected = render({ status: 'exited', message: 'Terminal could not be started.', attached: true })
    expect(rejected).toContain('Terminal could not be started.')
    expect(rejected).toContain('Restart')
  })

  it('shows nothing while the shell runs', () => {
    expect(render({ status: 'running', attached: true })).toBe('')
  })
})

describe('terminal session retry', () => {
  it('opens the session again after the first open failed', async () => {
    const target: TerminalTarget = { kind: 'draft', draftId: 'retry', projectId: null }
    const atom = terminalSessionAtom(terminalSessionAtomKey(target, 'term-1'))
    const registry = AtomRegistry.make()
    let deliver: (event: TerminalSessionEvent) => void = () => undefined
    const nextEvent = () => new Promise<TerminalSessionEvent>(resolve => (deliver = resolve))
    const unsubscribe = subscribeTerminalSession(target, 'term-1', event => deliver(event))
    try {
      const failed = nextEvent()
      const release = registry.mount(atom)
      expect(await failed).toEqual({ _tag: 'failed', message: 'Terminal could not be started.' })
      const reopened = nextEvent()
      registry.refresh(atom)
      expect(await reopened).toMatchObject({ _tag: 'snapshot', status: 'running' })
      expect(server.opens).toBe(2)
      release()
    } finally {
      unsubscribe()
      registry.dispose()
    }
  })
})
