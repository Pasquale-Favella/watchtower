import { ORB_SIZE } from '@watchtower/shared/schemas/orb'

import { WatchtowerIcon } from '@/renderer/components/blocks/WatchtowerIcon'
import { useOrbDrag } from '@/renderer/orb/beacon-hooks'
import { useOrbBeaconStore } from '@/renderer/orb/beacon-store'
import { cn } from '@/renderer/platform/lib/utils'
import { displayShortcutForAction } from '@/renderer/platform/shortcuts'

/**
 * A click is the only gesture, deliberately: opening then folding, or a drag then a click, both read as a double-click
 * and would reopen the full app by accident.
 */
export function OrbBeacon({ className }: { className?: string }) {
  const { expanded, scanning, requestPlacement: request } = useOrbBeaconStore()
  // A click is the user's own request, so the panel opens focused.
  const toggle = (): void => void request(expanded ? 'fold' : 'open')
  const drag = useOrbDrag(toggle)
  const summon = displayShortcutForAction('summonOrb')

  return (
    <button
      type="button"
      aria-label={expanded ? 'Fold Watchtower panel' : 'Show Watchtower panel'}
      // A native title: the 64px window would clip a rendered tooltip.
      title={expanded ? undefined : `Watchtower · ${summon}`}
      {...drag}
      // A secondary or middle press takes focus from an open panel, so fold it rather than strand it unfocused.
      onPointerDownCapture={event => {
        if (event.button !== 0 && expanded) void request('fold')
      }}
      onContextMenu={event => event.preventDefault()}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          toggle()
        }
      }}
      className={cn('grid cursor-grab place-items-center p-1 outline-none active:cursor-grabbing', className)}
      style={{ width: ORB_SIZE, height: ORB_SIZE }}
    >
      <span className="orb-disc bg-card text-primary ring-primary/40 relative grid size-full place-items-center overflow-hidden rounded-full shadow-lg ring-1 transition-transform duration-150 hover:scale-105">
        <span aria-hidden className="orb-beacon absolute inset-0 rounded-full" data-scanning={scanning} />
        <span aria-hidden className="bg-card absolute inset-[3px] rounded-full" />
        <WatchtowerIcon className="relative" size={26} />
      </span>
    </button>
  )
}
