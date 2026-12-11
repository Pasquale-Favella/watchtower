import { RegistryContext } from '@effect/atom-react'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { connectionInspectionAtom } from '@/renderer/features/workspace/connections/connection-atoms.js'
import { useSelectedConnectionInspection } from '@/renderer/features/workspace/connections/connection-hooks.js'
import type { WorkspaceConnectionInspection } from '@/shared/schemas/workspace-connections.js'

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
      expect(first).toMatchObject({ data: parent, pending: false, error: null })
      expect(second).toMatchObject({ data: side, pending: true, error: null })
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
      expect(first).toMatchObject({ data: parent, pending: false, error: null })
      expect(second).toMatchObject({ data: null, pending: false, error: 'Side agent unavailable' })
    } finally {
      registry.dispose()
    }
  })
})
