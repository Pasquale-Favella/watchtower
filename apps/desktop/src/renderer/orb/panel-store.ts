import { useAtomSet, useAtomValue } from '@effect/atom-react'

import { orbItemsAtom, panelViewAtom, readyChatsAtom } from '@/renderer/orb/chats-atoms.js'
import { orbControls } from '@/renderer/orb/native-shell.js'
import {
  orbRecentSlot,
  orbTodaySlot,
  scanStartErrorAtom,
  scanStartPendingAtom,
  startScanAtom,
} from '@/renderer/orb/panel-atoms.js'
import { placementAtom } from '@/renderer/orb/placement-atoms.js'
import { remoteOf } from '@/renderer/platform/hooks/use-remote-query'
import { useScanning } from '@/renderer/platform/hooks/use-scan-store'
import { useCurrencyFormatter } from '@/renderer/platform/lib/use-currency-formatter'

export function useOrbPanelStore() {
  const { currency, formatUsd } = useCurrencyFormatter()
  const placement = useAtomValue(placementAtom)
  const today = remoteOf(useAtomValue(orbTodaySlot.resultAtom))
  const recent = remoteOf(useAtomValue(orbRecentSlot.resultAtom))
  const scanning = useScanning()
  const scanPending = useAtomValue(scanStartPendingAtom)
  const scanCommandError = useAtomValue(scanStartErrorAtom)
  const startScan = useAtomSet(startScanAtom)
  const view = useAtomValue(panelViewAtom)
  const showView = useAtomSet(panelViewAtom)
  const waiting = useAtomValue(orbItemsAtom).length
  const ready = useAtomValue(readyChatsAtom)

  return {
    currency,
    formatUsd,
    peek: placement.peek,
    today,
    recent,
    scanning,
    scanPending,
    scanCommandError,
    startScan,
    orbControls,
    view,
    showView,
    waiting,
    ready,
  }
}
