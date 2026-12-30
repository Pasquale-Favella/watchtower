import { useAtomSet, useAtomValue } from '@effect/atom-react'

import { orbSummaryAtom } from '@/renderer/orb/chats-atoms.js'
import { orbView } from '@/renderer/orb/chats-view.js'
import { placementAtom, requestPlacementAtom } from '@/renderer/orb/placement-atoms.js'
import { useScanning } from '@/renderer/platform/hooks/use-scan-store'

export function useOrbBeaconStore() {
  const { expanded, awaySince } = useAtomValue(placementAtom)
  const summary = useAtomValue(orbSummaryAtom)
  const scanning = useScanning()
  const requestPlacement = useAtomSet(requestPlacementAtom)

  return { expanded, scanning, requestPlacement, view: orbView(summary, awaySince) }
}
