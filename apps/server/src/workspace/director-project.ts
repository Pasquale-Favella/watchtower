import { projectIdSchema, workspaceCheckoutIdSchema } from '@watchtower/shared/schemas/workspace'

import { managedDirectoryProject } from './managed-directory-project.js'

export const DIRECTOR_PROJECT_ID = projectIdSchema.make('workspace-director-project')
export const DIRECTOR_CHECKOUT_ID = workspaceCheckoutIdSchema.make('workspace-director-checkout')

/** Unlike Coach, its chat survives a restart. */
export const ensureDirectorProject = managedDirectoryProject({
  projectId: DIRECTOR_PROJECT_ID,
  checkoutId: DIRECTOR_CHECKOUT_ID,
  name: 'Director',
  flag: 'isDirector',
})
