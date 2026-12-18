import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import { FileDiff } from 'lucide-react'

import { useStableHandler } from '@/renderer/platform/hooks/use-stable-handler.js'

import { DiffTab } from './DiffTab.js'
import { InspectionNotice } from './inspection-ui.js'
import type { RightPanelSurfaceDefinition } from './surface-registry.js'
import type { RightPanelControls } from './use-right-panel.js'

/** The checkout's Diff. Off the launcher, and blank if a Diff tab lingers, while the checkout has no Git history. */
export function useDiffSurface({
  scope,
  available,
  controls,
  onReferencePath,
}: {
  /** Stable while the checkout is the same, so the memoized Diff tab skips panel renders. */
  readonly scope: CheckoutScope | null
  readonly available: boolean
  readonly controls: RightPanelControls
  readonly onReferencePath: (path: string) => void
}): RightPanelSurfaceDefinition {
  const openFile = useStableHandler((path: string) => controls.openFile(path))
  const referencePath = useStableHandler((path: string) => onReferencePath(path))
  return {
    kinds: ['diff'],
    icon: FileDiff,
    launcher: available
      ? {
          label: 'Diff',
          hint: scope ? 'Review changes' : 'Choose a project to review changes',
          onAdd: scope ? () => controls.openSurface('diff') : undefined,
        }
      : undefined,
    render: () => {
      if (!scope) return <InspectionNotice>Choose a project to inspect its checkout.</InspectionNotice>
      if (!available) return null
      return <DiffTab scope={scope} onOpenFile={openFile} onReferencePath={referencePath} />
    },
  }
}
