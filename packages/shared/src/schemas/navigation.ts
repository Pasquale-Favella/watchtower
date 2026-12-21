import * as Schema from 'effect/Schema'

/**
 * The app's sections and their route paths (ADR 0014) — the single source of
 * truth. The renderer's app/navigation.ts re-exports these for every nav
 * entry point; they live in shared/ because a `Section` also crosses the wire
 * (the background orb asks the main process to open the app on one).
 */

/** Navigation targets retained for IPC compatibility. Analytics sidebar order
 * lives in NAV_SECTIONS; the workspace target selects its application vertical. */
export const SECTIONS = [
  'overview',
  'sessions',
  'pullRequests',
  'spend',
  'optimize',
  'models',
  'compare',
  // Coach & Skills (ADR 0017): one unified surface where every harness run is
  // a free-form coach prompt (coaching or skill authoring, same agent).
  'coachSkills',
  'workspace',
  'settings',
] as const

export const sectionSchema = Schema.Literals(SECTIONS)
export type Section = Schema.Schema.Type<typeof sectionSchema>

/** Sections with a route of their own; Settings opens as a dialog instead. */
export type RoutedSection = Exclude<Section, 'settings'>

/** Route paths. The router owns identity; every nav entry point (sidebar,
 * shortcuts, "See all ›", session rows, the orb) routes through here. */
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
} as const satisfies Record<RoutedSection, string> & { sessionDetail: (id: string) => string }
