import type * as Rpc from 'effect/rpc/Rpc'
import * as RpcGroup from 'effect/rpc/RpcGroup'

import { AcpRegistryRpcGroup } from './acp-registry.js'
import { AnalyticsRpcGroup, GetOverview } from './analytics.js'
import { AutomationsRpcGroup } from './automations.js'
import { CheckoutActionsRpcGroup } from './checkout-actions.js'
import { CheckoutInspectionRpcGroup } from './checkout-inspection.js'
import { CheckoutNavigationRpcGroup } from './checkout-navigation.js'
import { ConfigRpcGroup } from './config.js'
import { ConversationForkRpcGroup } from './conversation-forks.js'
import { DirectorRpcGroup } from './director.js'
import { ExternalEditorsRpcGroup } from './external-editors.js'
import { HarnessAuthRpcGroup } from './harness-auth.js'
import { HarnessMaintenanceRpcGroup } from './harness-maintenance.js'
import { HarnessSettingsRpcGroup } from './harness-settings.js'
import { named, RpcInstrumentation } from './instrumentation.js'
import { LedgerRpcGroup } from './ledger.js'
import { LifecycleRpcGroup } from './lifecycle.js'
import { NativeRpcGroup, StartScan } from './native.js'
import { OrbChatsRpcGroup } from './orb-chats.js'
import { DESKTOP_APPLICATION_TAGS, DESKTOP_ORB_TAGS } from './routing.js'
import { OrbShellRpcGroup, ShellRpcGroup } from './shell.js'
import { SourceControlRpcGroup } from './source-control.js'
import { TerminalRpcGroup } from './terminal.js'
import { WorkspaceRpcGroup } from './workspace.js'
import { WorkspaceDelegationRpcGroup } from './workspace-delegations.js'
import { WorkspaceDeviceRpcGroup } from './workspace-devices.js'
import { WorkspacePreviewRpcGroup } from './workspace-preview.js'
import { WorkspacePullRequestRpcGroup } from './workspace-pull-requests.js'
import { WorkspaceSideChatRpcGroup } from './workspace-side-chats.js'

// The group name labels each method's spans and metric series.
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
  .merge(named('director', DirectorRpcGroup))
  .merge(named('automations', AutomationsRpcGroup))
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
  .merge(named('harness-auth', HarnessAuthRpcGroup))
  .merge(named('lifecycle', LifecycleRpcGroup.omit('panel:events', 'beacon:events')))
  .middleware(RpcInstrumentation)
/** RpcGroup offers only `omit`, so everything else is omitted. */
const pick = <R extends Rpc.Any, const Tags extends ReadonlyArray<R['_tag']>>(
  group: RpcGroup.RpcGroup<R>,
  tags: Tags,
): RpcGroup.RpcGroup<Extract<R, { readonly _tag: Tags[number] }>> => {
  const kept: ReadonlyArray<string> = tags
  // `omit` needs literal tags for a precise type; the computed rest leaves exactly the picked
  // methods.
  return group.omit(...[...group.requests.keys()].filter(tag => !kept.includes(tag))) as unknown as RpcGroup.RpcGroup<
    Extract<R, { readonly _tag: Tags[number] }>
  >
}

export const PanelRpcGroup = named('analytics', RpcGroup.make(GetOverview))
  .merge(named('native', RpcGroup.make(StartScan)))
  .merge(named('orb-chats', OrbChatsRpcGroup.omit('orb-chats:summary')))
  .merge(named('workspace', pick(WorkspaceRpcGroup, ['workspace:respond'])))
  .merge(named('director', pick(DirectorRpcGroup, ['director:approve', 'director:dismiss'])))
  .merge(named('lifecycle', LifecycleRpcGroup.omit('app:events', 'beacon:events')))
  .merge(named('orb-shell', OrbShellRpcGroup))
  .middleware(RpcInstrumentation)
export const BeaconRpcGroup = named('lifecycle', LifecycleRpcGroup.omit('app:events', 'panel:events'))
  .merge(named('orb-chats', OrbChatsRpcGroup.omit('orb-chats:list')))
  .merge(named('orb-shell', OrbShellRpcGroup))
  .middleware(RpcInstrumentation)

// The desktop shell serves the tags in routing.ts and the Watchtower server the rest (ADR 0060).
export const DesktopApplicationRpcGroup = pick(ApplicationRpcGroup, DESKTOP_APPLICATION_TAGS)
export const ServerApplicationRpcGroup = ApplicationRpcGroup.omit(...DESKTOP_APPLICATION_TAGS)
export const DesktopPanelRpcGroup = pick(PanelRpcGroup, DESKTOP_ORB_TAGS)
export const ServerPanelRpcGroup = PanelRpcGroup.omit(...DESKTOP_ORB_TAGS)
export const DesktopBeaconRpcGroup = pick(BeaconRpcGroup, DESKTOP_ORB_TAGS)
export const ServerBeaconRpcGroup = BeaconRpcGroup.omit(...DESKTOP_ORB_TAGS)
