import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { createMascotActor, type MascotActor } from './mascot-actor.js'
import type { MascotAct } from './mascot-timeline.js'

/** The actor outlives act changes, which is what lets one act blend into the next. */
export function useMascotMotion<T extends Element>(act: MascotAct, animated: boolean): RefObject<T | null> {
  const root = useRef<T>(null)
  const actor = useRef<MascotActor>(null)
  useLayoutEffect(() => {
    if (!animated || !root.current) return
    const created = createMascotActor(root.current)
    actor.current = created
    return () => {
      actor.current = null
      created.dispose()
    }
  }, [animated])
  useLayoutEffect(() => {
    if (animated) actor.current?.play(act)
  }, [act, animated])
  return root
}

const ONCE_MS = 3_200

/** True after the act had its moment. Another act starts over. */
export function useActPlayed(act: MascotAct, once: boolean): boolean {
  const [played, setPlayed] = useState<MascotAct | null>(null)
  useEffect(() => {
    if (!once) return
    const timer = window.setTimeout(() => setPlayed(act), ONCE_MS)
    return () => window.clearTimeout(timer)
  }, [act, once])
  return once && played === act
}
