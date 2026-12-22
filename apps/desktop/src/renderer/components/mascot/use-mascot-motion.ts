import { type RefObject, useLayoutEffect, useRef } from 'react'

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
