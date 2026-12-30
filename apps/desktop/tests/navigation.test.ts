import { createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
import { ROUTES, SECTIONS } from '@watchtower/shared/schemas/navigation'
import { sessionDetailSearchSchema } from '@watchtower/shared/schemas/views'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import * as Schema from 'effect/Schema'
import { beforeEach, describe, expect, it } from 'vitest'

import {
  appVerticalAtom,
  lastAnalyticsDestinationAtom,
  syncAppVerticalFromRouteAtom,
} from '../src/renderer/platform/atoms/app-vertical-atoms.js'
import {
  navigateToSection,
  navigateToSession,
  navigateToVertical,
  routeFor,
  routeForVertical,
  sectionForPath,
  setRouter,
  setSettingsOpener,
} from '../src/renderer/platform/navigation.js'
import { NAV_SECTIONS } from '../src/renderer/platform/shortcuts.js'

beforeEach(() => {
  setRouter(() => {})
})

describe('navigation (ADR 0014)', () => {
  it('retains the navigation targets used by IPC callers', () => {
    expect(SECTIONS).toEqual([
      'overview',
      'sessions',
      'pullRequests',
      'spend',
      'optimize',
      'models',
      'compare',
      'coachSkills',
      'workspace',
      'design',
      'settings',
    ])
  })

  it('maps every section to its route path', () => {
    expect(routeFor('overview')).toBe('/')
    expect(routeFor('sessions')).toBe('/sessions')
    expect(routeFor('pullRequests')).toBe('/pull-requests')
    expect(routeFor('spend')).toBe('/spend')
    expect(routeFor('optimize')).toBe('/optimize')
    expect(routeFor('models')).toBe('/models')
    expect(routeFor('compare')).toBe('/compare')
    expect(routeFor('coachSkills')).toBe('/coach-skills')
  })

  it('maps the saved vertical to its startup route', () => {
    expect(routeForVertical('workspace')).toBe('/workspace')
    expect(routeForVertical('design')).toBe('/design')
    expect(routeForVertical('analytics')).toBe('/')
  })

  it('builds the session-detail path from an id', () => {
    expect(ROUTES.sessionDetail('abc')).toBe('/sessions/abc')
  })

  it('round-trips section routes back to sections', () => {
    SECTIONS.filter(section => section !== 'settings').forEach(section =>
      expect(sectionForPath(routeFor(section))).toBe(section),
    )
  })

  it('treats any session-detail path as the sessions section and unknown paths as overview', () => {
    expect(sectionForPath('/sessions/some-id')).toBe('sessions')
    expect(sectionForPath('/sessions')).toBe('sessions')
    expect(sectionForPath('/unknown')).toBe('overview')
  })

  it('navigateToSection drives the configured router', () => {
    const calls: string[] = []
    setRouter(to => {
      calls.push(to)
    })
    navigateToSection('models')
    expect(calls).toEqual(['/models'])
  })

  it('opens Settings through the injected dialog opener without navigating', () => {
    const calls: string[] = []
    let opened = 0
    setRouter(to => calls.push(to))
    setSettingsOpener(() => {
      opened += 1
    })

    navigateToSection('settings')

    expect(opened).toBe(1)
    expect(calls).toEqual([])
    expect(NAV_SECTIONS).toContain('settings')
  })

  it('navigateToSession drives the configured router to the detail path', () => {
    const calls: string[] = []
    setRouter(to => {
      calls.push(to)
    })
    navigateToSession('abc')
    expect(calls).toEqual(['/sessions/abc'])
  })

  it('remembers the resolved Analytics route and source search across vertical switches', async () => {
    const registry = AtomRegistry.make()
    const root = createRootRoute()
    const sessionDetail = createRoute({
      getParentRoute: () => root,
      path: '/sessions/$sessionId',
      validateSearch: Schema.decodeUnknownSync(sessionDetailSearchSchema),
    })
    const workspace = createRoute({ getParentRoute: () => root, path: '/workspace' })
    const router = createRouter({
      routeTree: root.addChildren([sessionDetail, workspace]),
      history: createMemoryHistory({ initialEntries: ['/sessions/session-1?sourceId=2'] }),
    })
    await router.load()

    const syncFromResolvedRoute = () => {
      const { pathname, search } = router.state.location
      const sourceId = typeof search.sourceId === 'number' ? search.sourceId : undefined
      registry.set(syncAppVerticalFromRouteAtom, { pathname, ...(sourceId === undefined ? {} : { sourceId }) })
    }
    syncFromResolvedRoute()
    expect(registry.get(lastAnalyticsDestinationAtom)).toEqual({ to: '/sessions/session-1', sourceId: 2 })

    let navigation = Promise.resolve()
    setRouter((to, sourceId) => {
      navigation = router.navigate({ to, search: sourceId === undefined ? {} : { sourceId } })
    })
    navigateToVertical('workspace', registry.get(lastAnalyticsDestinationAtom))
    await navigation
    syncFromResolvedRoute()
    expect(router.state.location.pathname).toBe('/workspace')
    expect(registry.get(appVerticalAtom)).toBe('workspace')

    navigateToVertical('analytics', registry.get(lastAnalyticsDestinationAtom))
    await navigation
    syncFromResolvedRoute()
    expect(router.state.location.pathname).toBe('/sessions/session-1')
    expect(router.state.location.search).toEqual({ sourceId: 2 })
    expect(registry.get(lastAnalyticsDestinationAtom)).toEqual({ to: '/sessions/session-1', sourceId: 2 })
    registry.dispose()
  })

  it('retains source search through TanStack navigation while legacy routes stay source-free', async () => {
    const root = createRootRoute()
    const detail = createRoute({
      getParentRoute: () => root,
      path: '/sessions/$sessionId',
      validateSearch: Schema.decodeUnknownSync(sessionDetailSearchSchema),
    })
    const history = createMemoryHistory({ initialEntries: ['/sessions/duplicate?sourceId=2'] })
    const router = createRouter({ routeTree: root.addChildren([detail]), history })
    await router.load()
    expect(router.state.matches.at(-1)?.search).toEqual({ sourceId: 2 })
    let navigation = Promise.resolve()
    setRouter((to, sourceId) => {
      navigation = router.navigate({ to, search: sourceId === undefined ? {} : { sourceId } })
    })
    for (const sourceId of [1, 2]) {
      navigateToSession('duplicate', sourceId)
      await navigation
      expect(router.state.location.pathname).toBe('/sessions/duplicate')
      expect(router.state.location.search).toEqual({ sourceId })
      expect(router.state.matches.at(-1)?.search).toEqual({ sourceId })
    }
    navigateToSession('duplicate')
    await navigation
    expect(router.state.location.search).toEqual({})
  })

  it.each([0, -1, 1.5, Infinity, NaN, '2', null])('rejects malformed source search %s', sourceId => {
    expect(() => Schema.decodeUnknownSync(sessionDetailSearchSchema)({ sourceId })).toThrow()
  })
})
