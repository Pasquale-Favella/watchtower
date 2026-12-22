import { useAtom } from '@effect/atom-react'
import { useMemo } from 'react'

import type { SidebarResize } from '@/renderer/components/ui/sidebar-width'

import { SIDEBAR_DEFAULT_WIDTH, SIDEBAR_WIDTH_BOUNDS, sidebarWidthAtom } from './sidebar-width-atoms.js'

export function useSidebarWidth(): SidebarResize {
  const [width, onWidthChange] = useAtom(sidebarWidthAtom)
  return useMemo(
    () => ({ ...SIDEBAR_WIDTH_BOUNDS, defaultWidth: SIDEBAR_DEFAULT_WIDTH, width, onWidthChange }),
    [onWidthChange, width],
  )
}
