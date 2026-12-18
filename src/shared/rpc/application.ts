import * as RpcGroup from 'effect/rpc/RpcGroup'

import { AcpRegistryRpcGroup } from '@/shared/rpc/acp-registry.js'
import { AnalyticsRpcGroup, GetOverview } from '@/shared/rpc/analytics.js'
import { CheckoutActionsRpcGroup } from '@/shared/rpc/checkout-actions.js'
import { CheckoutInspectionRpcGroup } from '@/shared/rpc/checkout-inspection.js'
import { CheckoutNavigationRpcGroup } from '@/shared/rpc/checkout-navigation.js'
import { ConfigRpcGroup } from '@/shared/rpc/config.js'
import { ConversationForkRpcGroup } from '@/shared/rpc/conversation-forks.js'
import { ExternalEditorsRpcGroup } from '@/shared/rpc/external-editors.js'
import { HarnessAuthRpcGroup } from '@/shared/rpc/harness-auth.js'
import { HarnessInstallRpcGroup } from '@/shared/rpc/harness-install.js'
import { HarnessMaintenanceRpcGroup } from '@/shared/rpc/harness-maintenance.js'
import { HarnessSettingsRpcGroup } from '@/shared/rpc/harness-settings.js'
import { named, RpcInstrumentation } from '@/shared/rpc/instrumentation.js'
import { LedgerRpcGroup } from '@/shared/rpc/ledger.js'
import { LifecycleRpcGroup } from '@/shared/rpc/lifecycle.js'
import { NativeRpcGroup, StartScan } from '@/shared/rpc/native.js'
import { OrbShellRpcGroup, ShellRpcGroup } from '@/shared/rpc/shell.js'
import { SourceControlRpcGroup } from '@/shared/rpc/source-control.js'
import { TerminalRpcGroup } from '@/shared/rpc/terminal.js'
import { WorkspaceRpcGroup } from '@/shared/rpc/workspace.js'
import { WorkspaceDelegationRpcGroup } from '@/shared/rpc/workspace-delegations.js'
import { WorkspaceDeviceRpcGroup } from '@/shared/rpc/workspace-devices.js'
import { WorkspacePreviewRpcGroup } from '@/shared/rpc/workspace-preview.js'
import { WorkspacePullRequestRpcGroup } from '@/shared/rpc/workspace-pull-requests.js'
import { WorkspaceSideChatRpcGroup } from '@/shared/rpc/workspace-side-chats.js'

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
