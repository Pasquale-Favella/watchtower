import type { AutomationDraft, AutomationView } from '@watchtower/shared/schemas/automation'

const FIELDS = ['name', 'prompt', 'projectId', 'agent', 'accessMode', 'destination', 'timing'] as const

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)

/** Someone else, such as Director, changed what the form edits after it was opened. */
export const changedSince = (opened: AutomationView, latest: AutomationView): boolean =>
  FIELDS.some(field => !same(opened[field], latest[field]))

/** The draft, with the latest value of each field the user left as it was. */
export function keepLatest(draft: AutomationDraft, opened: AutomationView, latest: AutomationView): AutomationDraft {
  const untouched = FIELDS.filter(field => same(draft[field], opened[field]))
  return { ...draft, ...Object.fromEntries(untouched.map(field => [field, latest[field]])) }
}
