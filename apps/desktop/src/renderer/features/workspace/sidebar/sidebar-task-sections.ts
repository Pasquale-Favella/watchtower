import type { TaskId } from '@watchtower/shared/schemas/workspace'
import * as Schema from 'effect/Schema'

import { sidebarTaskPresentation, type TaskSectionId } from '../delegation/sidebar-delegation.js'
import { compareTaskActivity } from '../projects/project-ui.js'
import type { SidebarTask } from './sidebar-task-pages.js'

/** Chats waiting for the user's next message. */
export const READY_SECTION_ID = 'open' satisfies TaskSectionId

const TASK_SECTIONS: ReadonlyArray<{ readonly id: TaskSectionId; readonly label: string }> = [
  { id: 'attention', label: 'Needs attention' },
  { id: READY_SECTION_ID, label: 'Ready' },
  { id: 'working', label: 'Working' },
  { id: 'inProgress', label: 'In progress' },
  { id: 'blocked', label: 'Blocked' },
  { id: 'inReview', label: 'In review' },
  { id: 'completed', label: 'Completed' },
  { id: 'archived', label: 'Archived' },
]

export interface SidebarTaskSection {
  readonly id: TaskSectionId
  readonly label: string
  readonly tasks: ReadonlyArray<SidebarTask>
}

export function sidebarTaskSections(tasks: ReadonlyArray<SidebarTask>): ReadonlyArray<SidebarTaskSection> {
  const bySection = new Map<TaskSectionId, SidebarTask[]>()
  for (const task of tasks) {
    const { section } = sidebarTaskPresentation(task)
    const listed = bySection.get(section)
    if (listed) listed.push(task)
    else bySection.set(section, [task])
  }
  return TASK_SECTIONS.flatMap(section => {
    const listed = bySection.get(section.id)
    return listed ? [{ ...section, tasks: listed.sort(compareTaskActivity) }] : []
  })
}

/** Settled chats pile up and are the oldest, so these groups start collapsed and reach into chats not loaded yet. */
function sectionIsHistory(sectionId: TaskSectionId): boolean {
  return sectionId === 'completed' || sectionId === 'archived'
}

/** Live groups hold recent chats, which are on the first page: only Ready and the history groups fetch more. */
export function sectionFetchesMore(sectionId: TaskSectionId): boolean {
  return sectionId === READY_SECTION_ID || sectionIsHistory(sectionId)
}

export const sectionChoicesSchema = Schema.Record(Schema.String, Schema.Boolean)
export type SectionChoices = Schema.Schema.Type<typeof sectionChoicesSchema>

export function sectionIsExpanded(choices: SectionChoices, sectionId: TaskSectionId): boolean {
  return choices[sectionId] ?? !sectionIsHistory(sectionId)
}

/** Groups opened to show a Delegated Task's parent. Not saved: the user did not ask for them. */
export interface SectionReveal {
  readonly section: TaskSectionId | undefined
  readonly taskId: TaskId | null
  readonly opened: ReadonlySet<TaskSectionId>
}

/** Opens `section` once per selection, so a group the user closes afterwards stays closed. */
export function revealTaskSection(
  reveal: SectionReveal,
  section: TaskSectionId | undefined,
  taskId: TaskId | null,
): SectionReveal {
  if (reveal.section === section && reveal.taskId === taskId) return reveal
  return { section, taskId, opened: section ? new Set([...reveal.opened, section]) : reveal.opened }
}

export function closeRevealedSection(reveal: SectionReveal, section: TaskSectionId): SectionReveal {
  return { ...reveal, opened: new Set([...reveal.opened].filter(id => id !== section)) }
}

const FIRST_ROWS = 10
/** Search results are what the user asked for, so more of them show at once. */
const FIRST_SEARCH_ROWS = 50
const MORE_ROWS = 20

export function sidebarRowLimit(steps: number, searching: boolean): number {
  return (searching ? FIRST_SEARCH_ROWS : FIRST_ROWS) + steps * MORE_ROWS
}

/** The selected chat stays listed beyond the limit, and in a collapsed group, whose limit is 0. */
export function sidebarRowsWithin(
  tasks: ReadonlyArray<SidebarTask>,
  limit: number,
  selectedTaskId: string | null,
): ReadonlyArray<SidebarTask> {
  return tasks.filter((task, index) => index < limit || task.id === selectedTaskId)
}
