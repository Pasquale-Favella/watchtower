import { useAtomSet, useAtomValue } from '@effect/atom-react'

import { placementAtom, requestPlacementAtom } from '@/renderer/orb/placement-atoms.js'
import { useScanning } from '@/renderer/platform/hooks/use-scan-store'

export function useOrbBeaconStore() {
  const expanded = useAtomValue(placementAtom).expanded
  const scanning = useScanning()
  const requestPlacement = useAtomSet(requestPlacementAtom)

  return { expanded, scanning, requestPlacement }
}
