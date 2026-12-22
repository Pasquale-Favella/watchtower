import { Outlet } from '@tanstack/react-router'

import { StatusBar } from '@/renderer/features/shell/StatusBar'
import { TopBar } from '@/renderer/features/shell/TopBar'
import { motionClass } from '@/renderer/platform/lib/motion'

/** Settings is full-bleed and skips this strip (ADR 0014). */
export function DashboardLayout() {
  return (
    <>
      <TopBar />
      <div
        className={motionClass(
          'flex min-h-0 flex-1 flex-col items-center gap-4 overflow-y-auto px-5 pt-4 pb-4',
          'section-fade',
        )}
      >
        <Outlet />
      </div>
      <StatusBar />
    </>
  )
}
