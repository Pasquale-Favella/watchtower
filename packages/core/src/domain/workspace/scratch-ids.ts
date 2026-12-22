import { projectIdSchema, workspaceCheckoutIdSchema } from '@watchtower/shared/schemas/workspace'

export const SCRATCH_PROJECT_ID = projectIdSchema.make('workspace-scratch-project')
export const SCRATCH_ROOT_CHECKOUT_ID = workspaceCheckoutIdSchema.make('workspace-scratch-checkout')
