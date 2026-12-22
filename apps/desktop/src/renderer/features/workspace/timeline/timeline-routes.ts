import { createContext, useContext } from 'react'

export interface TimelineRoutes {
  readonly openDiff?: (() => void) | undefined
  readonly runShellCommand?: ((command: string) => void) | undefined
}

export const TimelineRoutesContext = createContext<TimelineRoutes>({})

export function useTimelineRoutes(): TimelineRoutes {
  return useContext(TimelineRoutesContext)
}
