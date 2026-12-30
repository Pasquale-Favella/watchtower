import { AcpRegistryRpcGroup } from '@watchtower/shared/rpc/acp-registry'
import { AutomationsRpcGroup } from '@watchtower/shared/rpc/automations'
import { CheckoutActionsRpcGroup } from '@watchtower/shared/rpc/checkout-actions'
import { CheckoutInspectionRpcGroup } from '@watchtower/shared/rpc/checkout-inspection'
import { CheckoutNavigationRpcGroup } from '@watchtower/shared/rpc/checkout-navigation'
import { ConversationForkRpcGroup } from '@watchtower/shared/rpc/conversation-forks'
import { DirectorRpcGroup } from '@watchtower/shared/rpc/director'
import { ExternalEditorsRpcGroup } from '@watchtower/shared/rpc/external-editors'
import { HarnessAuthRpcGroup } from '@watchtower/shared/rpc/harness-auth'
import { HarnessMaintenanceRpcGroup } from '@watchtower/shared/rpc/harness-maintenance'
import { HarnessSettingsRpcGroup } from '@watchtower/shared/rpc/harness-settings'
import { LedgerRpcGroup } from '@watchtower/shared/rpc/ledger'
import { ShellRpcGroup } from '@watchtower/shared/rpc/shell'
import { SourceControlRpcGroup } from '@watchtower/shared/rpc/source-control'
import { TerminalRpcGroup } from '@watchtower/shared/rpc/terminal'
import { WorkspaceRpcGroup } from '@watchtower/shared/rpc/workspace'
import { WorkspaceDelegationRpcGroup } from '@watchtower/shared/rpc/workspace-delegations'
import { WorkspaceDeviceRpcGroup } from '@watchtower/shared/rpc/workspace-devices'
import { WorkspacePreviewRpcGroup } from '@watchtower/shared/rpc/workspace-preview'
import { WorkspacePullRequestRpcGroup } from '@watchtower/shared/rpc/workspace-pull-requests'
import { WorkspaceSideChatRpcGroup } from '@watchtower/shared/rpc/workspace-side-chats'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'

import { nativeHandlers } from '../../src/rpc/native-handlers.js'

const unexpected = () => Effect.die(new Error('Unexpected native RPC operation in a data-query test'))

export const unexpectedShellRpcs = ShellRpcGroup.of({
  'shell:events': () => Stream.die(new Error('Unexpected shell subscription in a data-query test')),
  'shell:notice': unexpected,
  'shell:open-external': unexpected,
  'shell:open-settings': unexpected,
})
export const unexpectedShellHandlers = ShellRpcGroup.toLayer(unexpectedShellRpcs)

export const unexpectedCheckoutInspectionHandlers = CheckoutInspectionRpcGroup.toLayer({
  'checkout:diffPreview': unexpected,
  'checkout:filePatch': unexpected,
  'checkout:branches': unexpected,
  'checkout:commits': unexpected,
  'checkout:listEntries': unexpected,
  'checkout:readFile': unexpected,
  'checkout:writeFile': unexpected,
})

export const unexpectedLedgerHandlers = LedgerRpcGroup.toLayer({
  'ledger:status': () => Stream.concat(Stream.make({ _tag: 'ready' } as const), Stream.never),
  'ledger:rebuild': unexpected,
  'ledger:reveal': unexpected,
})

export const unexpectedSourceControlHandlers = SourceControlRpcGroup.toLayer({
  'sourceControl:discover': unexpected,
  'sourceControl:settings': unexpected,
  'sourceControl:updateSettings': unexpected,
})

export const unexpectedHarnessHandlers = Layer.mergeAll(
  HarnessSettingsRpcGroup.toLayer({
    'harnessSettings:get': unexpected,
    'harnessSettings:update': unexpected,
    'harnessSettings:refresh': unexpected,
  }),
  HarnessMaintenanceRpcGroup.toLayer({
    'harnessMaintenance:list': unexpected,
    'harnessMaintenance:check': unexpected,
    'harnessMaintenance:update': unexpected,
  }),
  AcpRegistryRpcGroup.toLayer({
    'acpRegistry:search': unexpected,
    'acpRegistry:prepare': unexpected,
    'acpRegistry:uninstall': unexpected,
  }),
  HarnessAuthRpcGroup.toLayer({
    'harnessAuth:state': unexpected,
    'harnessAuth:start': unexpected,
    'harnessAuth:respond': unexpected,
    'harnessAuth:complete': unexpected,
    'harnessAuth:cancel': unexpected,
    'harnessAuth:logout': unexpected,
  }),
)

export const unexpectedTerminalHandlers = TerminalRpcGroup.toLayer({
  'terminal:open': unexpected,
  'terminal:adoptDraft': unexpected,
  'terminal:attach': () => Stream.die(new Error('Unexpected terminal subscription in a data-query test')),
  'terminal:write': unexpected,
  'terminal:resize': unexpected,
  'terminal:restart': unexpected,
  'terminal:close': unexpected,
  'terminal:list': unexpected,
})

const unexpectedCheckoutNavigationHandlers = CheckoutNavigationRpcGroup.toLayer({
  'checkout:openFile': unexpected,
  'checkout:revealFile': unexpected,
  'checkout:downloadFile': unexpected,
})

const unexpectedExternalEditorsHandlers = ExternalEditorsRpcGroup.toLayer({
  'editors:list': unexpected,
})

const unexpectedCheckoutActionsRpcGroupHandlers = CheckoutActionsRpcGroup.toLayer({
  'checkout:gitStatus': unexpected,
  'checkout:stage': unexpected,
  'checkout:unstage': unexpected,
  'checkout:commit': unexpected,
})

const unexpectedWorkspacePreviewRpcGroupHandlers = WorkspacePreviewRpcGroup.toLayer({
  'preview:bind': unexpected,
  'preview:tabs': unexpected,
  'preview:tabEvents': () => Stream.die(new Error('Unexpected resource subscription in a data-query test')),
  'preview:configure': unexpected,
  'preview:pick': unexpected,
  'preview:cancelPick': unexpected,
  'preview:capture': unexpected,
  'preview:focusApp': unexpected,
  'preview:open': unexpected,
  'preview:navigate': unexpected,
  'preview:command': unexpected,
  'preview:layout': unexpected,
  'preview:close': unexpected,
  'preview:adopt': unexpected,
  'preview:events': () => Stream.die(new Error('Unexpected resource subscription in a data-query test')),
})

const unexpectedWorkspaceDeviceRpcGroupHandlers = WorkspaceDeviceRpcGroup.toLayer({
  'devices:connect': unexpected,
  'devices:list': unexpected,
  'devices:boot': unexpected,
  'devices:shutdown': unexpected,
  'devices:screenshot': unexpected,
  'devices:action': unexpected,
  'devices:install': unexpected,
})

const unexpectedWorkspacePullRequestRpcGroupHandlers = WorkspacePullRequestRpcGroup.toLayer({
  'pull-requests:list': unexpected,
  'pull-requests:detail': unexpected,
  'pull-requests:byUrl': unexpected,
  'pull-requests:checks': unexpected,
  'pull-requests:diff': unexpected,
  'pull-requests:threads': unexpected,
  'pull-requests:comment': unexpected,
  'pull-requests:review': unexpected,
  'pull-requests:reply': unexpected,
  'pull-requests:resolveThread': unexpected,
  'pull-requests:action': unexpected,
  'pull-requests:update': unexpected,
  'pull-requests:create': unexpected,
})

const unexpectedWorkspaceSideChatRpcGroupHandlers = WorkspaceSideChatRpcGroup.toLayer({
  'sideChat:create': unexpected,
  'sideChat:get': unexpected,
  'sideChat:list': unexpected,
  'sideChat:bringBack': unexpected,
  'sideChat:delete': unexpected,
})

const unexpectedConversationForkRpcGroupHandlers = ConversationForkRpcGroup.toLayer({
  'conversationFork:create': unexpected,
  'conversationFork:links': unexpected,
})

const unexpectedWorkspaceDelegationRpcGroupHandlers = WorkspaceDelegationRpcGroup.toLayer({
  'delegation:list': unexpected,
  'delegation:get': unexpected,
  'delegation:cancel': unexpected,
})

const unexpectedDirectorRpcGroupHandlers = DirectorRpcGroup.toLayer({
  'director:overview': unexpected,
  'director:activity': unexpected,
  'director:openChat': unexpected,
  'director:saveSettings': unexpected,
  'director:checkNow': unexpected,
  'director:approve': unexpected,
  'director:dismiss': unexpected,
  'director:saveLesson': unexpected,
  'director:deleteLesson': unexpected,
  'director:learning': unexpected,
  'director:learn': unexpected,
  'director:approveSuggestion': unexpected,
  'director:rejectSuggestions': unexpected,
})

const unexpectedAutomationsRpcGroupHandlers = AutomationsRpcGroup.toLayer({
  'automations:list': unexpected,
  'automations:runs': unexpected,
  'automations:save': unexpected,
  'automations:setEnabled': unexpected,
  'automations:runNow': unexpected,
  'automations:delete': unexpected,
})

export const unexpectedWorkspacePanelHandlers = Layer.mergeAll(
  unexpectedAutomationsRpcGroupHandlers,
  unexpectedCheckoutNavigationHandlers,
  unexpectedExternalEditorsHandlers,
  unexpectedCheckoutActionsRpcGroupHandlers,
  unexpectedWorkspacePreviewRpcGroupHandlers,
  unexpectedWorkspaceDeviceRpcGroupHandlers,
  unexpectedWorkspacePullRequestRpcGroupHandlers,
  unexpectedWorkspaceSideChatRpcGroupHandlers,
  unexpectedConversationForkRpcGroupHandlers,
  unexpectedWorkspaceDelegationRpcGroupHandlers,
  unexpectedDirectorRpcGroupHandlers,
)

export const unexpectedWorkspaceHandlers = WorkspaceRpcGroup.toLayer({
  'workspace:status': unexpected,
  'workspace:importAttachment': unexpected,
  'workspace:previewAttachment': unexpected,
  'workspace:searchPromptContext': unexpected,
  'workspace:resolvePromptReference': unexpected,
  'workspace:attachPromptContext': unexpected,
  'workspace:listConnections': unexpected,
  'workspace:inspectConnection': unexpected,
  'workspace:ensureScratchProject': unexpected,
  'workspace:ensureCoachProject': unexpected,
  'workspace:getCoachChat': unexpected,
  'workspace:discardCoachChat': unexpected,
  'workspace:chooseProjectDirectory': unexpected,
  'workspace:browseDirectories': unexpected,
  'workspace:remoteSourceReadiness': unexpected,
  'workspace:lookupGitHubRepository': unexpected,
  'workspace:createProject': unexpected,
  'workspace:cloneProject': unexpected,
  'workspace:registerProject': unexpected,
  'workspace:initializeProjectGit': unexpected,
  'workspace:createTask': unexpected,
  'workspace:renameTask': unexpected,
  'workspace:setTaskArchived': unexpected,
  'workspace:listBranches': unexpected,
  'workspace:switchBranch': unexpected,
  'workspace:createWorktree': unexpected,
  'workspace:listProjects': unexpected,
  'workspace:getProject': unexpected,
  'workspace:listTasks': unexpected,
  'workspace:readTaskDetail': unexpected,
  'workspace:readTaskSnapshot': unexpected,
  'workspace:listNativeAgentSessions': unexpected,
  'workspace:readConversationPage': unexpected,
  'workspace:listPendingRuntimeRequests': unexpected,
  'workspace:readWorkspacePayload': unexpected,
  'workspace:listQueuedFollowUps': unexpected,
  'workspace:listRequestResponses': unexpected,
  'workspace:listSteerIntents': unexpected,
  'workspace:startRun': unexpected,
  'workspace:interrupt': unexpected,
  'workspace:respond': unexpected,
  'workspace:steer': unexpected,
  'workspace:enqueueFollowUp': unexpected,
  'workspace:cancelQueuedFollowUp': unexpected,
  'workspace:promoteQueuedFollowUp': unexpected,
  'workspace:events': () => Stream.die(new Error('Unexpected workspace subscription in a data-query test')),
})

export const unexpectedNativeHandlers = Layer.mergeAll(
  nativeHandlers({
    startScan: unexpected,
    isScanActive: unexpected,
    exportData: unexpected,
    getLedgerMcpStatus: unexpected,
    setLedgerMcpStartupMode: unexpected,
    getLedgerMcpConnection: unexpected,
    regenerateLedgerMcpToken: unexpected,
    getAppVersion: unexpected,
    dismissSkill: unexpected,
    saveSkill: unexpected,
  }),
  unexpectedShellHandlers,
  unexpectedWorkspaceHandlers,
  unexpectedCheckoutInspectionHandlers,
  unexpectedSourceControlHandlers,
  unexpectedTerminalHandlers,
  unexpectedWorkspacePanelHandlers,
  unexpectedHarnessHandlers,
  unexpectedLedgerHandlers,
)
