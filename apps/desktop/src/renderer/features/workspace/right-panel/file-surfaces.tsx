import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import { File, Files } from 'lucide-react'

import { DropdownMenuItem, DropdownMenuSeparator } from '@/renderer/components/ui/dropdown-menu'

import type { WorkspaceImageContext } from '../panel-host/WorkspaceImageAnnotation.js'
import { FilePanel, FilesTab } from './FilesTab.js'
import { InspectionNotice } from './inspection-ui.js'
import { surfaceResource } from './right-panel-state.js'
import type { RightPanelSurfaceDefinition } from './surface-registry.js'
import { useFlushFileEdits } from './use-file-edit-session.js'
import type { RightPanelControls } from './use-right-panel.js'

const NO_CHECKOUT = <InspectionNotice>Choose a project to inspect its checkout.</InspectionNotice>

/** The file browser and one tab per opened file. Closing a file tab saves its pending edits first. */
export function useFileSurfaces({
  scope,
  controls,
  reveal,
  onReferencePath,
  onAddImage,
}: {
  readonly scope: CheckoutScope | null
  readonly controls: RightPanelControls
  /** A review comment's line to scroll its file tab to. */
  readonly reveal: { readonly path: string; readonly line: number } | null
  readonly onReferencePath: (path: string) => void
  readonly onAddImage?: ((image: WorkspaceImageContext) => Promise<void>) | undefined
}): readonly [files: RightPanelSurfaceDefinition, file: RightPanelSurfaceDefinition] {
  const flushFileEdits = useFlushFileEdits()
  const openFile = (path: string) => {
    controls.openFile(path)
  }
  const files: RightPanelSurfaceDefinition = {
    kinds: ['files'],
    icon: Files,
    launcher: {
      label: 'Files',
      hint: scope ? 'Browse files' : 'Choose a project to browse files',
      onAdd: scope ? () => controls.openSurface('files') : undefined,
    },
    render: () =>
      scope ? (
        <FilesTab scope={scope} onReferencePath={onReferencePath} onAddImage={onAddImage} onOpenFile={openFile} />
      ) : (
        NO_CHECKOUT
      ),
  }
  const file: RightPanelSurfaceDefinition = {
    kinds: ['file'],
    icon: File,
    beforeClose: surface => (scope ? flushFileEdits(scope, surfaceResource(surface)) : true),
    menuItems: surface => (
      <>
        <DropdownMenuItem
          onClick={() => {
            void navigator.clipboard.writeText(surfaceResource(surface)).catch(() => undefined)
          }}
        >
          Copy file path
        </DropdownMenuItem>
        <DropdownMenuSeparator />
      </>
    ),
    render: surface => {
      if (!scope) return NO_CHECKOUT
      const path = surfaceResource(surface)
      return (
        <FilePanel
          scope={scope}
          path={path}
          revealLine={reveal?.path === path ? reveal.line : null}
          onAddImage={onAddImage}
          onOpenFile={openFile}
          onReferencePath={onReferencePath}
        />
      )
    },
  }
  return [files, file]
}
