import * as Schema from 'effect/Schema'

/** In shared because a `Section` crosses the wire: the orb asks main to open the app on one. */

/** Also accepted over IPC. The sidebar order lives in NAV_SECTIONS. */
export const SECTIONS = [
  'overview',
  'sessions',
  'pullRequests',
  'spend',
  'optimize',
  'models',
  'compare',
  'coachSkills',
  'workspace',
  'director',
  'automations',
  'settings',
] as const

export const sectionSchema = Schema.Literals(SECTIONS)
export type Section = Schema.Schema.Type<typeof sectionSchema>

/** Settings opens as a dialog instead of a route. */
export type RoutedSection = Exclude<Section, 'settings'>

export const ROUTES = {
  overview: '/',
  sessions: '/sessions',
  sessionDetail: (id: string) => `/sessions/${id}`,
  pullRequests: '/pull-requests',
  spend: '/spend',
  optimize: '/optimize',
  models: '/models',
  compare: '/compare',
  coachSkills: '/coach-skills',
  workspace: '/workspace',
  director: '/director',
  automations: '/automations',
} as const satisfies Record<RoutedSection, string> & { sessionDetail: (id: string) => string }
