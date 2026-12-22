import { useOrbBeaconBootstrap } from '@/renderer/orb/beacon-hooks'
import { OrbBeacon } from '@/renderer/orb/OrbBeacon'

/** This window never resizes and holds no ledger data; the spend panel is its own window (`OrbPanelApp`). */
export function OrbApp() {
  useOrbBeaconBootstrap()
  return (
    <div className="text-foreground h-full w-full font-sans">
      <OrbBeacon />
    </div>
  )
}
