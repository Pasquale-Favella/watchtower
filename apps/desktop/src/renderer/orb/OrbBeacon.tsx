import { ORB_SIZE } from '@watchtower/shared/schemas/orb'

import { WatchtowerIcon } from '@/renderer/components/blocks/WatchtowerIcon'
import { WatchtowerMascot } from '@/renderer/components/mascot/WatchtowerMascot'
import { useOrbDrag } from '@/renderer/orb/beacon-hooks'
import { useOrbBeaconStore } from '@/renderer/orb/beacon-store'
import { OrbRing } from '@/renderer/orb/OrbRing'
import { ORB_TONE_BADGE } from '@/renderer/orb/tones'
import { cn } from '@/renderer/platform/lib/utils'
import { displayShortcutForAction } from '@/renderer/platform/shortcuts'

/**
 * A click is the only gesture, deliberately: opening then folding, or a drag then a click, both read as a double-click
 * and would reopen the full app by accident.
 */
export function OrbBeacon({ className }: { className?: string }) {
  const { expanded, scanning, requestPlacement: request, view } = useOrbBeaconStore()
  const { look, waiting, segments, status } = view
  const busy = segments.length > 0
  // A click is the user's own request, so the panel opens focused.
  const toggle = (): void => void request(expanded ? 'fold' : 'open')
  const drag = useOrbDrag(toggle)
  const summon = displayShortcutForAction('summonOrb')

  return (
    <button
      type="button"
      aria-label={`${expanded ? 'Fold' : 'Show'} Watchtower panel${status ? `, ${status}` : ''}`}
      // A native title: the 64px window would clip a rendered tooltip.
      title={expanded ? undefined : `${status ?? 'Watchtower'} · ${summon}`}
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
      className={cn('relative grid cursor-grab place-items-center p-1 outline-none active:cursor-grabbing', className)}
      style={{ width: ORB_SIZE, height: ORB_SIZE }}
    >
      <span className="orb-disc bg-card text-primary ring-primary/40 relative grid size-full place-items-center overflow-hidden rounded-full shadow-lg ring-1 transition-transform duration-150 hover:scale-105">
        {/* The ring takes the place of the sweep, which redraws for as long as it is there. */}
        {(!busy || scanning) && (
          <span aria-hidden className="orb-beacon absolute inset-0 rounded-full" data-scanning={scanning} />
        )}
        <span aria-hidden className="bg-card absolute inset-[3px] rounded-full" />
        {busy && <OrbRing segments={segments} badge={waiting > 0} />}
        {look ? (
          <WatchtowerMascot
            key={`${look.character}:${look.mood}:${waiting}`}
            character={look.character}
            mood={look.mood}
            motion="once"
            size={30}
            className="relative"
          />
        ) : (
          <WatchtowerIcon className="relative" size={26} />
        )}
      </span>
      {look && (
        <span
          aria-hidden
          className={cn(
            'ring-card absolute top-0 right-0 grid h-[19px] min-w-[19px] place-items-center rounded-full px-1 text-[11px] leading-none font-bold tabular-nums ring-2',
            ORB_TONE_BADGE[look.tone],
          )}
        >
          {waiting > 9 ? '9+' : waiting}
        </span>
      )}
    </button>
  )
}
