import { persistedAtom } from '@/renderer/platform/atoms/persisted.js'

import { type SectionChoices, sectionChoicesSchema } from './sidebar-task-sections.js'

const NO_CHOICES: SectionChoices = {}

export const sectionChoicesAtom = persistedAtom(
  'watchtower.workspace.sidebar-sections.v1',
  sectionChoicesSchema,
  NO_CHOICES,
)
