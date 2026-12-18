import { RegistryContext } from '@effect/atom-react'
import type { WorkspaceConnectionInspection } from '@watchtower/shared/schemas/workspace-connections'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { connectionInspectionAtom } from '@/renderer/features/workspace/connections/connection-atoms.js'
import { useSelectedConnectionInspection } from '@/renderer/features/workspace/connections/connection-hooks.js'

const supported = { support: 'supported' as const, restrictions: [], evidence: [] }

function inspection(connectionId: string): WorkspaceConnectionInspection {
  return {
    connectionId,
    driverId: 'acp',
    protocol: { state: 'initialized' },
    authentication: 'unknown',
    capabilities: {
      openSession: supported,
      loadSession: supported,
      submit: supported,
      interrupt: supported,
      steer: supported,
      respond: supported,
      reconcile: supported,
      models: { state: 'unknown', items: [] },
      modes: { state: 'unknown', items: [] },
    },
  }
}

type Inspection = ReturnType<typeof useSelectedConnectionInspection>

function renderInspections(
  registry: AtomRegistry.AtomRegistry,
  ids: readonly (string | null)[],
): readonly Inspection[] {
  const captured: Inspection[] = []
  function Inspections(): null {
    captured.length = 0
    for (const id of ids) captured.push(useSelectedConnectionInspection(id))
    return null
  }
  renderToStaticMarkup(createElement(RegistryContext.Provider, { value: registry }, createElement(Inspections)))
  return captured
}

describe('selected connection inspection', () => {
  it('keeps parent and side chat selections independent while sharing keyed cached facts', () => {
    const parent = inspection('parent-agent')
    const side = inspection('side-agent')
    const registry = AtomRegistry.make({
      initialValues: [
        [connectionInspectionAtom('parent-agent'), AsyncResult.success(parent)],
        [connectionInspectionAtom('side-agent'), AsyncResult.success(side, { waiting: true })],
      ],
    })
    try {
      const [first, second] = renderInspections(registry, ['parent-agent', 'side-agent'])
      expect(first).toEqual({
        inspection: { _tag: 'Ready', data: parent, refreshing: false, staleError: null },
        pending: false,
      })
      expect(second).toEqual({
        inspection: { _tag: 'Ready', data: side, refreshing: true, staleError: null },
        pending: true,
      })
    } finally {
      registry.dispose()
    }
  })

  it('does not expose the other composer failure as the successful parent inspection', () => {
    const parent = inspection('parent-agent')
    const registry = AtomRegistry.make({
      initialValues: [
        [connectionInspectionAtom('parent-agent'), AsyncResult.success(parent)],
        [connectionInspectionAtom('side-agent'), AsyncResult.fail(new Error('Side agent unavailable'))],
      ],
    })
    try {
      const [first, second] = renderInspections(registry, ['parent-agent', 'side-agent'])
      expect(first).toMatchObject({ inspection: { _tag: 'Ready', data: parent }, pending: false })
      expect(second).toEqual({
        inspection: { _tag: 'Failed', error: { kind: 'failed', message: 'Side agent unavailable' } },
        pending: false,
      })
    } finally {
      registry.dispose()
    }
  })

  it('reads nothing without a selected connection, distinct from an inspection that is loading', () => {
    const registry = AtomRegistry.make({
      initialValues: [[connectionInspectionAtom('slow-agent'), AsyncResult.initial(true)]],
    })
    try {
      const [idle, empty, loading] = renderInspections(registry, [null, '', 'slow-agent'])
      expect(idle).toEqual({ inspection: null, pending: false })
      expect(empty).toEqual({ inspection: null, pending: false })
      expect(loading).toEqual({ inspection: { _tag: 'Loading' }, pending: true })
    } finally {
      registry.dispose()
    }
  })

  it('keeps the facts with a stale error when a re-inspection fails', () => {
    const parent = inspection('parent-agent')
    const registry = AtomRegistry.make({
      initialValues: [
        [
          connectionInspectionAtom('parent-agent'),
          AsyncResult.fail(new Error('Agent crashed'), { previousSuccess: Option.some(AsyncResult.success(parent)) }),
        ],
      ],
    })
    try {
      const [first] = renderInspections(registry, ['parent-agent'])
      expect(first).toEqual({
        inspection: {
          _tag: 'Ready',
          data: parent,
          refreshing: false,
          staleError: { kind: 'failed', message: 'Agent crashed' },
        },
        pending: false,
      })
    } finally {
      registry.dispose()
    }
  })
})
