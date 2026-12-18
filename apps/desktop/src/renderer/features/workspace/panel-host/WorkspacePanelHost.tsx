import type { DraftTerminalTarget, TerminalTarget } from '@watchtower/shared/schemas/terminal'
import type { ConversationId, ProjectId, TaskId, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'

import { useBrowserSurface } from '../browser-preview/browser-surface.js'
import { useDeviceSurface } from '../devices/device-surface.js'
import { usePullRequestsSurface } from '../pull-requests/pull-requests-surface.js'
import type { RightPanelControls } from '../right-panel/use-right-panel.js'
import { WorkspaceRightPanel } from '../right-panel/WorkspaceRightPanel.js'
import { useSideChatSurface } from '../side-chat/side-chat-surface.js'
import { useTerminalSurface } from '../terminal/terminal-surface.js'
import type { TerminalExcerpt } from '../terminal/WorkspaceTerminalDrawer.js'
import type { useWorkspacePanelResources } from './use-workspace-panel-resources.js'
import type { WorkspaceImageContext } from './WorkspaceImageAnnotation.js'

interface Props {
  readonly projectId?: ProjectId | undefined
  readonly checkoutId?: WorkspaceCheckoutId | undefined
  /** False hides the Diff entry points, for a checkout with no Git history. Defaults to true. */
  readonly diffAvailable?: boolean | undefined
  readonly panel: RightPanelControls
  readonly resources: ReturnType<typeof useWorkspacePanelResources>
  readonly ownerKey: string
  readonly reviewOwnerKey?: string | undefined
  readonly terminalTarget: TerminalTarget
  readonly retainedTerminalTarget?: DraftTerminalTarget | undefined
  readonly onReferencePath: (path: string) => void
  readonly onAddToChat?: ((excerpt: TerminalExcerpt & { readonly label: string }) => void) | undefined
  readonly onToggleTerminal: () => void
  readonly onAddImage?: ((image: WorkspaceImageContext) => Promise<void>) | undefined
  readonly parent?: { readonly taskId: TaskId; readonly conversationId: ConversationId } | undefined
  readonly parentTitle?: string | undefined
  readonly parentBusy?: boolean | undefined
  readonly onRunShellCommand?: ((command: string) => void) | undefined
  readonly onReferenceText?: ((text: string) => void) | undefined
}

/** The right panel of a chat, with the surfaces its features register, in launcher order. */
export function WorkspacePanelHost(props: Props): React.JSX.Element {
  const { panel, resources, ownerKey } = props
  const surfaces = [
    useBrowserSurface({
      ownerKey,
      projectId: props.projectId,
      panel,
      resources,
      onAddImage: props.onAddImage,
      onToggleTerminal: props.onToggleTerminal,
    }),
    useTerminalSurface({
      terminalTarget: props.terminalTarget,
      retainedTerminalTarget: props.retainedTerminalTarget,
      panel,
      onOpenLink: url => resources.openBrowser(url),
      onAddToChat: props.onAddToChat,
    }),
    useDeviceSurface({ ownerKey, panel, resources, onAddImage: props.onAddImage }),
    usePullRequestsSurface({
      projectId: props.projectId,
      checkoutId: props.checkoutId,
      ownerKey,
      panel,
      onReferenceText: props.onReferenceText,
    }),
    useSideChatSurface({
      parent: props.parent,
      parentTitle: props.parentTitle,
      parentBusy: props.parentBusy,
      diffAvailable: props.diffAvailable,
      panel,
      onRunShellCommand: props.onRunShellCommand,
    }),
  ]
  return (
    <WorkspaceRightPanel
      reviewOwnerKey={props.reviewOwnerKey ?? props.parent?.conversationId ?? ownerKey}
      projectId={props.projectId}
      checkoutId={props.checkoutId}
      diffAvailable={props.diffAvailable}
      controls={panel}
      onReferencePath={props.onReferencePath}
      onAddImage={props.onAddImage}
      surfaces={surfaces}
    />
  )
}
