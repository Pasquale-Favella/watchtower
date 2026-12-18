import { Smartphone } from 'lucide-react'

import { surfaceLabel, surfaceResource } from '../right-panel/right-panel-state.js'
import type { RightPanelSurfaceDefinition } from '../right-panel/surface-registry.js'
import type { RightPanelControls } from '../right-panel/use-right-panel.js'
import type { useWorkspacePanelResources } from '../panel-host/use-workspace-panel-resources.js'
import type { WorkspaceImageContext } from '../panel-host/WorkspaceImageAnnotation.js'
import { WorkspaceDevicePanel } from './WorkspaceDevicePanel.js'

/** Device tabs: an Android device or iOS simulator mirrored in the panel. */
export function useDeviceSurface({
  ownerKey,
  panel,
  resources,
  onAddImage,
}: {
  readonly ownerKey: string
  readonly panel: RightPanelControls
  readonly resources: ReturnType<typeof useWorkspacePanelResources>
  readonly onAddImage?: ((image: WorkspaceImageContext) => Promise<void>) | undefined
}): RightPanelSurfaceDefinition {
  return {
    kinds: ['device'],
    icon: Smartphone,
    launcher: {
      label: 'Device',
      hint: 'Connect an Android device or iOS simulator',
      onAdd: () => panel.addSurface('device'),
    },
    title: surface => resources.titles[surface] ?? surfaceLabel(surface),
    render: (surface, visible) => (
      <WorkspaceDevicePanel
        ownerKey={ownerKey}
        tabId={surfaceResource(surface)}
        visible={visible}
        onTitleChange={title => resources.setTitle(surface, title)}
        onAddToChat={onAddImage}
      />
    ),
  }
}
