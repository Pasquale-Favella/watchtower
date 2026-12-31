// Components live in public-ui.ts, so importing a hook never pulls in the workspace UI and its workers.

export { useWorkspaceConnectionCatalog, useWorkspaceConnections } from './connections/connection-hooks'
export { workspaceConnectionsLifecycleHandler } from './connections/connection-lifecycle'
export { useWorkspaceDamage, useWorkspaceEvents, useWorkspaceQuery } from './hooks'
export { accessModeConfig, resolveAccessMode } from './model-picker/access-mode'
export { useWorkspaceAgentPreferences } from './model-picker/agent-preferences'
export { type AgentScope, AgentScopeContext, type AgentSelection } from './model-picker/agent-scope'
export { connectionForInstance } from './model-picker/connection-identity'
export { useWorkspaceHotkeys } from './navigation/use-workspace-hotkeys'
export { useWorkspaceNavigation } from './navigation/use-workspace-navigation'
export { useNewChatHandoff } from './new-chat/use-new-chat-handoff'
export { useAllProjects, useProjectName } from './projects/use-all-projects'
export { usePullRequestByUrl } from './pull-requests/use-pull-requests'
export { selectWorkspaceChat } from './navigation/navigation-atoms'
export {
  DEFAULT_SOURCE_CONTROL_PREFERENCES,
  MERGE_METHOD_OPTIONS,
  type MergeMethod,
  useSourceControlPreferences,
} from './source-control-preferences'
export { registerScopedWorkspaceQueries } from './workspace-atoms'
