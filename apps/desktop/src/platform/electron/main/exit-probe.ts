import { logOperationalEventAfterClose } from '@watchtower/infrastructure/logging/operational-log'
import { app, BrowserWindow, webContents } from 'electron'

import {
  type ExitProbe,
  exitQuitRecord,
  exitStallRecord,
  type ExitState,
  type LiveWorkers,
  ownedChildren,
  pageOf,
  type QuitStage,
  startExitWatchdog,
} from '@/platform/electron/main/exit-watchdog.js'

function read<A>(section: () => ReadonlyArray<A>): ReadonlyArray<A> {
  try {
    return section()
  } catch {
    return []
  }
}

function electronExitProbe(stage: () => QuitStage, workers: LiveWorkers): ExitProbe {
  return {
    read: (): ExitState => ({
      stage: stage(),
      windows: read(() =>
        BrowserWindow.getAllWindows().map(window => {
          const destroyed = window.isDestroyed()
          return {
            id: window.id,
            page: destroyed ? 'none' : pageOf(window.webContents.getURL()),
            destroyed,
            crashed: !destroyed && window.webContents.isCrashed(),
            visible: !destroyed && window.isVisible(),
          }
        }),
      ),
      webContents: read(() =>
        webContents.getAllWebContents().map(contents => {
          const destroyed = contents.isDestroyed()
          return {
            id: contents.id,
            type: destroyed ? 'none' : contents.getType(),
            page: destroyed ? 'none' : pageOf(contents.getURL()),
            destroyed,
            crashed: !destroyed && contents.isCrashed(),
          }
        }),
      ),
      workers: read(workers.threadIds),
      processes: read(() =>
        app
          .getAppMetrics()
          .map(metric => metric.type)
          .filter(type => type !== 'Browser'),
      ),
      resources: read(() => process.getActiveResourcesInfo()),
      children: ownedChildren(
        () => (process as { _getActiveHandles?: () => ReadonlyArray<unknown> })._getActiveHandles?.() ?? [],
      ),
    }),
  }
}

/**
 * Follows Electron's own quit (`will-quit`, then `quit`). `app.exit.quit` is written at `quit`, because after it the
 * event loop stops and the watchdog can no longer fire.
 */
export function armExitWatchdog(workers: LiveWorkers): void {
  let stage: QuitStage = 'released'
  const releasedAt = performance.now()
  app.once('will-quit', () => {
    stage = 'will-quit'
  })
  const probe = electronExitProbe(() => stage, workers)
  app.once('quit', () => {
    stage = 'quit'
    const record = exitQuitRecord(probe.read(), Math.round(performance.now() - releasedAt))
    logOperationalEventAfterClose(record.level, record.event, record.fields)
  })
  startExitWatchdog(probe, (state, stalledMs) => {
    const record = exitStallRecord(state, stalledMs)
    logOperationalEventAfterClose(record.level, record.event, record.fields)
  })
}
