import type { DesignScreen } from '@watchtower/shared/schemas/design'

import { Button } from '@/renderer/components/ui/button'

import type { CanvasPlace } from './canvas-commands'
import { useScreenOpening } from './use-editor'

/** Stands in for a panel that cannot show the screen yet, and says why. */
export function Opening({ place, screen }: { readonly place: CanvasPlace; readonly screen: DesignScreen }) {
  const { state, retry, reveal } = useScreenOpening(place, screen)
  if (state === 'opening') return <p className="text-muted-foreground p-3 text-xs">Opening the screen…</p>
  return (
    <div className="text-muted-foreground flex flex-col items-start gap-2 p-3 text-xs">
      {state === 'failed' ? "This screen couldn't be opened." : 'This screen is out of view.'}
      <Button type="button" variant="outline" size="xs" onClick={state === 'failed' ? retry : reveal}>
        {state === 'failed' ? 'Try again' : 'Show it'}
      </Button>
    </div>
  )
}
