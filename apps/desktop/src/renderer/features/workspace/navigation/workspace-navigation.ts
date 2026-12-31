import { conversationIdSchema, projectIdSchema, taskIdSchema } from '@watchtower/shared/schemas/workspace'
import * as Schema from 'effect/Schema'

export const WORKSPACE_NAVIGATION_STORAGE_KEY = 'watchtower.workspace.navigation.v1'

export const workspaceNavigationStateSchema = Schema.Struct({
  projectId: Schema.NullOr(projectIdSchema),
  taskId: Schema.NullOr(taskIdSchema),
  conversationId: Schema.NullOr(conversationIdSchema),
  navigationCollapsed: Schema.Boolean,
})

export type WorkspaceNavigationState = Schema.Schema.Type<typeof workspaceNavigationStateSchema>

export const defaultWorkspaceNavigationState: WorkspaceNavigationState = {
  projectId: null,
  taskId: null,
  conversationId: null,
  navigationCollapsed: false,
}

export function mergeWorkspaceNavigation(
  current: WorkspaceNavigationState,
  update: Partial<WorkspaceNavigationState>,
): WorkspaceNavigationState {
  return { ...current, ...update }
}
