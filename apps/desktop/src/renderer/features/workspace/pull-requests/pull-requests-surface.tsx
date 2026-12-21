import type { ProjectId, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import { GitPullRequest } from 'lucide-react'

import { surfaceKind, surfaceResource } from '../right-panel/right-panel-state.js'
import type { RightPanelSurfaceDefinition } from '../right-panel/surface-registry.js'
import type { RightPanelControls } from '../right-panel/use-right-panel.js'
import { WorkspacePullRequestsPanel } from './WorkspacePullRequestsPanel.js'

/** The repository's pull request list and one tab per opened pull request. Both need a project. */
export function usePullRequestsSurface({
  projectId,
  checkoutId,
  ownerKey,
  panel,
  onReferenceText,
}: {
  readonly projectId?: ProjectId | undefined
  readonly checkoutId?: WorkspaceCheckoutId | undefined
  readonly ownerKey: string
  readonly panel: RightPanelControls
  readonly onReferenceText?: ((text: string) => void) | undefined
}): RightPanelSurfaceDefinition {
  return {
    kinds: ['pull-requests', 'pull-request'],
    icon: GitPullRequest,
    launcher: {
      label: 'Pull requests',
      hint: projectId ? 'Browse repository pull requests' : 'Choose a project to browse pull requests',
      onAdd: projectId ? () => panel.openSurface('pull-requests') : undefined,
    },
    render: (surface, visible) => {
      if (!projectId) return null
      return (
        <WorkspacePullRequestsPanel
          scope={{ projectId, ...(checkoutId ? { checkoutId } : {}) }}
          number={surfaceKind(surface) === 'pull-request' ? Number(surfaceResource(surface)) : undefined}
          ownerKey={ownerKey}
          visible={visible}
          onOpenPullRequest={number => panel.addSurface('pull-request', String(number))}
          onReferenceText={onReferenceText}
        />
      )
    },
  }
}
