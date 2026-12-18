import * as RpcGroup from 'effect/rpc/RpcGroup'

import { AcpRegistryRpcGroup } from './acp-registry.js'
import { AnalyticsRpcGroup, GetOverview } from './analytics.js'
import { CheckoutActionsRpcGroup } from './checkout-actions.js'
import { CheckoutInspectionRpcGroup } from './checkout-inspection.js'
import { CheckoutNavigationRpcGroup } from './checkout-navigation.js'
import { ConfigRpcGroup } from './config.js'
import { ConversationForkRpcGroup } from './conversation-forks.js'
import { ExternalEditorsRpcGroup } from './external-editors.js'
import { HarnessAuthRpcGroup } from './harness-auth.js'
import { HarnessInstallRpcGroup } from './harness-install.js'
import { HarnessMaintenanceRpcGroup } from './harness-maintenance.js'
import { HarnessSettingsRpcGroup } from './harness-settings.js'
import { named, RpcInstrumentation } from './instrumentation.js'
import { LedgerRpcGroup } from './ledger.js'
import { LifecycleRpcGroup } from './lifecycle.js'
import { NativeRpcGroup, StartScan } from './native.js'
import { OrbShellRpcGroup, ShellRpcGroup } from './shell.js'
import { SourceControlRpcGroup } from './source-control.js'
import { TerminalRpcGroup } from './terminal.js'
import { WorkspaceRpcGroup } from './workspace.js'
import { WorkspaceDelegationRpcGroup } from './workspace-delegations.js'
import { WorkspaceDeviceRpcGroup } from './workspace-devices.js'
import { WorkspacePreviewRpcGroup } from './workspace-preview.js'
import { WorkspacePullRequestRpcGroup } from './workspace-pull-requests.js'
import { WorkspaceSideChatRpcGroup } from './workspace-side-chats.js'

// Each role's server instruments every method it serves; the group name labels its spans and metric series.
export const ApplicationRpcGroup = named('analytics', AnalyticsRpcGroup)
  .merge(named('config', ConfigRpcGroup))
  .merge(named('ledger', LedgerRpcGroup))
  .merge(named('workspace', WorkspaceRpcGroup))
  .merge(named('workspace-preview', WorkspacePreviewRpcGroup))
  .merge(named('workspace-devices', WorkspaceDeviceRpcGroup))
  .merge(named('workspace-pull-requests', WorkspacePullRequestRpcGroup))
  .merge(named('workspace-side-chats', WorkspaceSideChatRpcGroup))
  .merge(named('conversation-forks', ConversationForkRpcGroup))
  .merge(named('workspace-delegations', WorkspaceDelegationRpcGroup))
  .merge(named('checkout-inspection', CheckoutInspectionRpcGroup))
  .merge(named('checkout-actions', CheckoutActionsRpcGroup))
  .merge(named('checkout-navigation', CheckoutNavigationRpcGroup))
  .merge(named('external-editors', ExternalEditorsRpcGroup))
  .merge(named('source-control', SourceControlRpcGroup))
  .merge(named('terminal', TerminalRpcGroup))
  .merge(named('shell', ShellRpcGroup))
  .merge(named('native', NativeRpcGroup))
  .merge(named('harness-settings', HarnessSettingsRpcGroup))
  .merge(named('harness-maintenance', HarnessMaintenanceRpcGroup))
  .merge(named('acp-registry', AcpRegistryRpcGroup))
  .merge(named('harness-install', HarnessInstallRpcGroup))
  .merge(named('harness-auth', HarnessAuthRpcGroup))
  .merge(named('lifecycle', LifecycleRpcGroup.omit('panel:events', 'beacon:events')))
  .middleware(RpcInstrumentation)
export const PanelRpcGroup = named('analytics', RpcGroup.make(GetOverview))
  .merge(named('native', RpcGroup.make(StartScan)))
  .merge(named('lifecycle', LifecycleRpcGroup.omit('app:events', 'beacon:events')))
  .merge(named('orb-shell', OrbShellRpcGroup))
  .middleware(RpcInstrumentation)
export const BeaconRpcGroup = named('lifecycle', LifecycleRpcGroup.omit('app:events', 'panel:events'))
  .merge(named('orb-shell', OrbShellRpcGroup))
  .middleware(RpcInstrumentation)
