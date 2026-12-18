import type { ProjectId, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import { Maximize2, Minimize2, RefreshCw, X } from 'lucide-react'
import { useMemo, useState } from 'react'

import type { WorkspaceImageContext } from '../panel-host/WorkspaceImageAnnotation.js'
import { ReviewCommentsProvider } from '../review/ReviewCommentsProvider.js'
import { useDiffSurface } from './diff-surface.js'
import { useFileSurfaces } from './file-surfaces.js'
import { checkoutScope, surfaceKind } from './right-panel-state.js'
import * as RightPanel from './RightPanel.js'
import type { RightPanelSurfaceDefinition } from './surface-registry.js'
import { useCheckoutFocusRefresh, useRefreshCheckout } from './use-checkout-refresh.js'
import { useReviewCommentReveal } from './use-review-comment-reveal.js'
import type { RightPanelControls } from './use-right-panel.js'
import { useWideViewport } from './use-right-panel-sync.js'

export interface WorkspaceRightPanelProps {
  readonly projectId?: ProjectId | undefined
  readonly checkoutId?: WorkspaceCheckoutId | undefined
  /** False hides every Diff entry, including a Diff tab left from before, for checkouts with no Git history. */
  readonly diffAvailable?: boolean | undefined
  readonly controls: RightPanelControls
  readonly reviewOwnerKey?: string | undefined
  readonly onReferencePath: (path: string) => void
  readonly onAddImage?: ((image: WorkspaceImageContext) => Promise<void>) | undefined
  /** The host's surfaces, in launcher order. The checkout's Diff, Files and file tabs follow them. */
  readonly surfaces: ReadonlyArray<RightPanelSurfaceDefinition>
}

export function WorkspaceRightPanel(props: WorkspaceRightPanelProps): React.JSX.Element {
  return (
    <ReviewCommentsProvider ownerKey={props.reviewOwnerKey ?? `project:${props.projectId ?? 'none'}`}>
      <WorkspaceRightPanelContent {...props} />
    </ReviewCommentsProvider>
  )
}

function WorkspaceRightPanelContent(props: WorkspaceRightPanelProps): React.JSX.Element {
  const { controls } = props
  const diffAvailable = props.diffAvailable ?? true
  const wide = useWideViewport()
  const scopeProjectId = props.projectId
  const scopeCheckoutId = props.checkoutId
  // Stable across panel renders so the memoized Diff tab skips them.
  const scope = useMemo(
    () => (scopeProjectId ? checkoutScope(scopeProjectId, scopeCheckoutId) : null),
    [scopeProjectId, scopeCheckoutId],
  )
  const refreshCheckout = useRefreshCheckout()
  // An open panel shows what changed outside the app when the window comes back.
  useCheckoutFocusRefresh(controls.open && scope !== null)
  const [reveal, setReveal] = useState<{ readonly path: string; readonly line: number } | null>(null)
  useReviewCommentReveal(props.reviewOwnerKey, detail => {
    if (detail.mode === 'diff' && diffAvailable) controls.openSurface('diff')
    else {
      setReveal({ path: detail.path, line: detail.line })
      controls.openFile(detail.path)
    }
  })
  const diff = useDiffSurface({ scope, available: diffAvailable, controls, onReferencePath: props.onReferencePath })
  const [files, file] = useFileSurfaces({
    scope,
    controls,
    reveal,
    onReferencePath: props.onReferencePath,
    onAddImage: props.onAddImage,
  })
  const activeSurface = controls.active

  return (
    <RightPanel.Root controls={controls} surfaces={[...props.surfaces, diff, files, file]}>
      <RightPanel.Frame>
        <RightPanel.Header>
          <RightPanel.Tabs />
          <RightPanel.Actions>
            {scope && activeSurface && !['browser', 'terminal'].includes(surfaceKind(activeSurface)) && (
              <RightPanel.Action label="Refresh changes" onClick={() => refreshCheckout(scope)}>
                <RefreshCw />
              </RightPanel.Action>
            )}
            {wide && (
              <RightPanel.Action
                label={controls.maximized ? 'Restore panel size' : 'Maximize panel'}
                onClick={controls.toggleMaximized}
              >
                {controls.maximized ? <Minimize2 /> : <Maximize2 />}
              </RightPanel.Action>
            )}
            <RightPanel.Action label="Close right panel" onClick={() => controls.setOpen(false)}>
              <X />
            </RightPanel.Action>
          </RightPanel.Actions>
        </RightPanel.Header>
        <RightPanel.Launcher />
        <RightPanel.Surfaces />
      </RightPanel.Frame>
    </RightPanel.Root>
  )
}
