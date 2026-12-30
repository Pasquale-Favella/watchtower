import type { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { projectIdSchema, workspaceCheckoutIdSchema } from '@watchtower/shared/schemas/workspace'

import { managedDirectoryProject } from './managed-directory-project.js'

export const COACH_PROJECT_ID = projectIdSchema.make('workspace-coach-project')
export const COACH_CHECKOUT_ID = workspaceCheckoutIdSchema.make('workspace-coach-checkout')

export const ensureCoachProject = managedDirectoryProject({
  projectId: COACH_PROJECT_ID,
  checkoutId: COACH_CHECKOUT_ID,
  name: 'Coach',
  flag: 'isCoach',
})

/** Call once at startup, before the first Workspace request. */
export const sweepCoachChats = (store: WorkspaceStore['Service']) => store.sweepCoachChats()
