import gsap from 'gsap'

import { origins } from './mascot-art.js'
import { type MascotAct, type MascotCast, mascotTimeline } from './mascot-timeline.js'

export interface MascotActor {
  readonly play: (act: MascotAct) => void
  readonly dispose: () => void
}

let actors = 0

/** Mascots that appear together drift apart instead of moving in lockstep. */
function nextTempo(): number {
  return 0.94 + ((actors++ * 0.618) % 1) * 0.12
}

function castOf(root: Element): MascotCast {
  const part = (name: string, svgOrigin?: string) => {
    const target = root.querySelector(`[data-greeting=${name}]`)
    if (svgOrigin) gsap.set(target, { svgOrigin })
    return target
  }
  return {
    body: part('mascot', origins.body),
    base: part('base', origins.body),
    head: part('head', origins.head),
    eyes: part('eyes'),
    leftEye: part('leftEye', origins.leftEye),
    rightEye: part('rightEye', origins.rightEye),
  }
}

export function createMascotActor(root: Element): MascotActor {
  const cast = castOf(root)
  const tempo = nextTempo()
  let timeline: gsap.core.Timeline | undefined
  let onScreen = false
  const sync = () => {
    timeline?.paused(document.hidden || !onScreen)
  }
  const observer = new IntersectionObserver(entries => {
    onScreen = entries.at(-1)?.isIntersecting ?? false
    sync()
  })
  observer.observe(root)
  document.addEventListener('visibilitychange', sync)
  return {
    play: act => {
      timeline?.kill()
      const marks = [...root.querySelectorAll('[data-mascot-mark]')]
      for (const mark of marks) gsap.set(mark, { transformOrigin: '50% 50%' })
      timeline = mascotTimeline(cast, marks, act).timeScale(tempo)
      sync()
    },
    dispose: () => {
      timeline?.kill()
      observer.disconnect()
      document.removeEventListener('visibilitychange', sync)
    },
  }
}
