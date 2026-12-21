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

/** One section of the state; a section that cannot be read is empty rather than costing the whole record. */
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
 * Arms the exit watchdog once the quit coordinator released the quit. It follows Electron's own quit (`will-quit`,
 * then `quit`), writes an `app.exit.quit` record naming the workers and child processes still alive when `quit` is
 * reached (after it the event loop stops, so the watchdog cannot fire for a stall in native teardown), and writes `app.exit.stalled` if the process is still running
 * JavaScript {@link EXIT_STALL_MS} later. Both records go through the closed operational log's late writer.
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
