import { projectIdSchema, workspaceCheckoutIdSchema } from '@watchtower/shared/schemas/workspace'

/** The managed Project that holds chats started without a project. */
export const SCRATCH_PROJECT_ID = projectIdSchema.make('workspace-scratch-project')
/** The scratch Project's root checkout. Each chat gets its own checkout under it. */
export const SCRATCH_ROOT_CHECKOUT_ID = workspaceCheckoutIdSchema.make('workspace-scratch-checkout')
