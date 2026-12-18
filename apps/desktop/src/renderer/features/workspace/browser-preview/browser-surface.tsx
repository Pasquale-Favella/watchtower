import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import type { WorkspacePreviewShortcut } from '@watchtower/shared/schemas/workspace-preview'
import { Globe } from 'lucide-react'

import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'

import type { useWorkspacePanelResources } from '../panel-host/use-workspace-panel-resources.js'
import type { WorkspaceImageContext } from '../panel-host/WorkspaceImageAnnotation.js'
import { type RightPanelSurface, surfaceLabel, surfaceResource } from '../right-panel/right-panel-state.js'
import type { RightPanelSurfaceDefinition } from '../right-panel/surface-registry.js'
import type { RightPanelControls } from '../right-panel/use-right-panel.js'
import { WorkspaceBrowserPreview } from './WorkspaceBrowserPreview.js'

/** Browser tabs: a native web view per tab, closed in the main process when its tab closes. */
export function useBrowserSurface({
  ownerKey,
  projectId,
  panel,
  resources,
  onAddImage,
  onToggleTerminal,
}: {
  readonly ownerKey: string
  readonly projectId?: ProjectId | undefined
  readonly panel: RightPanelControls
  readonly resources: ReturnType<typeof useWorkspacePanelResources>
  readonly onAddImage?: ((image: WorkspaceImageContext) => Promise<void>) | undefined
  readonly onToggleTerminal: () => void
}): RightPanelSurfaceDefinition {
  function handleShortcut(surface: RightPanelSurface, action: Exclude<WorkspacePreviewShortcut, 'address'>): void {
    switch (action) {
      case 'new-tab':
        resources.openBrowser()
        break
      case 'toggle-panel':
        panel.toggle()
        break
      case 'toggle-terminal':
        onToggleTerminal()
        break
      case 'close-tab':
        void resources
          .closeBrowser(surface)
          .then(() => panel.closeSurface(surface))
          .catch(() =>
            showErrorToast(
              'workspace:panel:close',
              "Couldn't close tab",
              'Could not close the browser tab. Try again.',
            ),
          )
        break
      case 'next-tab':
      case 'previous-tab': {
        const surfaces = panel.surfaces
        const index = surfaces.indexOf(surface)
        const next = surfaces[(index + (action === 'next-tab' ? 1 : -1) + surfaces.length) % surfaces.length]
        if (next) panel.activate(next)
        break
      }
    }
  }
  return {
    kinds: ['browser'],
    icon: Globe,
    launcher: { label: 'Browser', hint: 'Open a browser tab', onAdd: () => resources.openBrowser() },
    title: surface => resources.titles[surface] ?? surfaceLabel(surface),
    release: resources.closeBrowser,
    render: (surface, visible) => (
      <WorkspaceBrowserPreview
        ownerKey={ownerKey}
        projectId={projectId}
        tabId={surfaceResource(surface)}
        initialUrl={resources.urls[surface]}
        visible={visible}
        onTitleChange={title => resources.setTitle(surface, title)}
        onNewTab={url => resources.openBrowser(url)}
        onAddToChat={onAddImage}
        onShortcut={action => handleShortcut(surface, action)}
      />
    ),
  }
}
