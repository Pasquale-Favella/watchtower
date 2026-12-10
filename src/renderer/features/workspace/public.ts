// Public surface of the workspace feature: other features import it only through this file.

export { useWorkspaceConnectionCatalog, useWorkspaceConnections } from './connections/connection-hooks'
export { workspaceConnectionsLifecycleHandler } from './connections/connection-lifecycle'
export { WorkspaceChatColumn } from './conversation/WorkspaceChatColumn'
export { useWorkspaceEvents } from './hooks'
export { accessModeConfig, resolveAccessMode } from './model-picker/access-mode'
export { useWorkspaceAgentPreferences } from './model-picker/agent-preferences'
export { connectionForInstance } from './model-picker/connection-identity'
export { WorkspaceNewChat } from './new-chat/WorkspaceNewChat'
export { WorkspaceSidebar } from './sidebar/WorkspaceSidebar'
export {
  DEFAULT_SOURCE_CONTROL_PREFERENCES,
  MERGE_METHOD_OPTIONS,
  type MergeMethod,
  useSourceControlPreferences,
} from './source-control-preferences'
