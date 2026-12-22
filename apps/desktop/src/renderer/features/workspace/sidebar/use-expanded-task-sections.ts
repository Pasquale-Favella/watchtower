import { useAtom } from '@effect/atom-react'
import type { TaskId } from '@watchtower/shared/schemas/workspace'
import { useState } from 'react'

import type { TaskSectionId } from '../delegation/sidebar-delegation.js'
import {
  closeRevealedSection,
  revealTaskSection,
  sectionIsExpanded,
  type SectionReveal,
} from './sidebar-task-sections.js'
import { sectionChoicesAtom } from './sidebar-task-sections-atoms.js'

export function useExpandedTaskSections(revealSection: TaskSectionId | undefined, selectedTaskId: TaskId | null) {
  const [choices, saveChoices] = useAtom(sectionChoicesAtom)
  const [reveal, setReveal] = useState<SectionReveal>(() => ({
    section: undefined,
    taskId: selectedTaskId,
    opened: new Set(),
  }))
  const nextReveal = revealTaskSection(reveal, revealSection, selectedTaskId)
  if (nextReveal !== reveal) setReveal(nextReveal)

  const isExpanded = (sectionId: TaskSectionId) =>
    nextReveal.opened.has(sectionId) || sectionIsExpanded(choices, sectionId)
  const toggle = (sectionId: TaskSectionId) => {
    saveChoices({ ...choices, [sectionId]: !isExpanded(sectionId) })
    setReveal(current => closeRevealedSection(current, sectionId))
  }
  return { isExpanded, toggle }
}
