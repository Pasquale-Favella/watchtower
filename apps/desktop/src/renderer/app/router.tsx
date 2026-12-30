import { createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
import { sessionDetailSearchSchema } from '@watchtower/shared/schemas/views'
import * as Schema from 'effect/Schema'

import { AnalyticsProvider } from '@/renderer/app/AnalyticsProvider'
import { AppRoot } from '@/renderer/app/AppRoot'
import { AutomationsView } from '@/renderer/features/automations/AutomationsView'
import { CoachSkillsView } from '@/renderer/features/coach-skills/CoachSkillsView'
import { CompareView } from '@/renderer/features/compare/CompareView'
import { DirectorView } from '@/renderer/features/director/DirectorView'
import { ModelsView } from '@/renderer/features/models/ModelsView'
import { OptimizeView } from '@/renderer/features/optimize/OptimizeView'
import { OverviewView } from '@/renderer/features/overview/OverviewView'
import { PullRequestsView } from '@/renderer/features/pull-requests/PullRequestsView'
import { SessionsView } from '@/renderer/features/sessions/SessionsView'
import { SessionView } from '@/renderer/features/sessions/SessionView'
import { DashboardLayout } from '@/renderer/features/shell/dashboard-layout'
import { SpendView } from '@/renderer/features/spend/SpendView'
import { WorkspaceView } from '@/renderer/features/workspace/WorkspaceView'
import { setRouter } from '@/renderer/platform/navigation'

// Created once at module scope so StrictMode's double render shares one router (ADR 0014).
const rootRoute = createRootRoute({ component: AppRoot })

const analyticsRoute = createRoute({ getParentRoute: () => rootRoute, id: 'analytics', component: AnalyticsProvider })
const dashboardRoute = createRoute({
  getParentRoute: () => analyticsRoute,
  id: 'dashboard',
  component: DashboardLayout,
})

const overviewRoute = createRoute({ getParentRoute: () => dashboardRoute, path: '/', component: OverviewView })
const sessionsRoute = createRoute({ getParentRoute: () => dashboardRoute, path: '/sessions', component: SessionsView })
const sessionDetailRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/sessions/$sessionId',
  validateSearch: Schema.decodeUnknownSync(sessionDetailSearchSchema),
  component: SessionView,
})
const pullRequestsRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/pull-requests',
  component: PullRequestsView,
})
const spendRoute = createRoute({ getParentRoute: () => dashboardRoute, path: '/spend', component: SpendView })
const optimizeRoute = createRoute({ getParentRoute: () => dashboardRoute, path: '/optimize', component: OptimizeView })
const modelsRoute = createRoute({ getParentRoute: () => dashboardRoute, path: '/models', component: ModelsView })
const compareRoute = createRoute({ getParentRoute: () => dashboardRoute, path: '/compare', component: CompareView })
const coachSkillsRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: '/coach-skills',
  component: CoachSkillsView,
})

const workspaceRoute = createRoute({ getParentRoute: () => rootRoute, path: '/workspace', component: WorkspaceView })

const directorRoute = createRoute({ getParentRoute: () => rootRoute, path: '/director', component: DirectorView })

const automationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/automations',
  component: AutomationsView,
})

const routeTree = rootRoute.addChildren([
  analyticsRoute.addChildren([
    dashboardRoute.addChildren([
      overviewRoute,
      sessionsRoute,
      sessionDetailRoute,
      pullRequestsRoute,
      spendRoute,
      optimizeRoute,
      modelsRoute,
      compareRoute,
      coachSkillsRoute,
    ]),
  ]),
  workspaceRoute,
  directorRoute,
  automationsRoute,
])

export const router = createRouter({
  routeTree,
  history: createMemoryHistory({ initialEntries: ['/workspace'] }),
})

setRouter((to, sourceId) => {
  void router.navigate({ to, search: sourceId === undefined ? {} : { sourceId } })
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
