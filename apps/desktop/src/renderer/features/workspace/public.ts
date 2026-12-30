// Components live in public-ui.ts, so importing a hook never pulls in the workspace UI and its workers.

export { useWorkspaceConnectionCatalog, useWorkspaceConnections } from './connections/connection-hooks'
export { workspaceConnectionsLifecycleHandler } from './connections/connection-lifecycle'
export { useWorkspaceEvents } from './hooks'
export { accessModeConfig, resolveAccessMode } from './model-picker/access-mode'
export { useWorkspaceAgentPreferences } from './model-picker/agent-preferences'
export { connectionForInstance } from './model-picker/connection-identity'
export { useNewChatHandoff } from './new-chat/use-new-chat-handoff'
export { usePullRequestByUrl } from './pull-requests/use-pull-requests'
export {
  DEFAULT_SOURCE_CONTROL_PREFERENCES,
  MERGE_METHOD_OPTIONS,
  type MergeMethod,
  useSourceControlPreferences,
} from './source-control-preferences'
export { isTerminalFocusTarget } from './terminal/terminal-keys'
