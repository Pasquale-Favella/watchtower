import gsap from 'gsap'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMascotActor } from '../src/renderer/components/mascot/mascot-actor.js'
import { type MascotAct, mascotTimeline } from '../src/renderer/components/mascot/mascot-timeline.js'
import { type MascotMood, WatchtowerMascot } from '../src/renderer/components/mascot/WatchtowerMascot.js'

const marks: Record<MascotMood, string | null> = {
  idle: null,
  queued: null,
  starting: null,
  working: '<path data-mascot-mark',
  thinking: '<circle data-mascot-mark',
  stopping: null,
  approval: null,
  question: '>?</text>',
  alert: '>!</text>',
  delegating: '<circle data-mascot-mark',
  done: null,
}
describe('WatchtowerMascot', () => {
  it.each(Object.entries(marks))('renders the static %s pose with motion disabled', (name, mark) => {
    const markup = renderToStaticMarkup(createElement(WatchtowerMascot, { mood: name as MascotMood }))
    expect(markup).toContain(`data-mascot-mood="${name}"`)
    expect(markup).toContain('data-greeting="mascot"')
    expect(markup).toContain('aria-hidden="true"')
    expect(markup).not.toContain('role="img"')
    if (name !== 'idle') expect(markup).toContain('transform="')
    if (mark) expect(markup).toContain(mark)
    else expect(markup).not.toContain('data-mascot-mark')
  })

  it('dresses Director with a headset whose mask is its own, with a microphone only when it is large', () => {
    const director = (mood: MascotMood, size?: number) =>
      createElement(WatchtowerMascot, { mood, character: 'director', ...(size ? { size } : {}) })
    const pair = renderToStaticMarkup(createElement('div', null, director('idle'), director('idle')))
    const masks = [...pair.matchAll(/<mask id="([^"]+)"/g)].map(match => match[1])
    expect(new Set(masks).size).toBe(2)
    for (const mask of masks) expect(pair).toContain(`mask="url(#${mask})"`)
    expect(pair).not.toContain('data-mascot-mark')
    const waves = renderToStaticMarkup(director('approval')).match(/data-mascot-mark/g)
    expect(waves).toHaveLength(2)
    const boom = 'M270 540'
    expect(renderToStaticMarkup(director('idle', 16))).not.toContain(boom)
    expect(renderToStaticMarkup(director('idle', 24))).toContain(boom)
  })

  it('exposes a named image when given a title', () => {
    const markup = renderToStaticMarkup(
      createElement(WatchtowerMascot, { mood: 'done', title: 'Work completed', size: 96 }),
    )
    expect(markup).toContain('role="img"')
    expect(markup).toContain('aria-label="Work completed"')
    expect(markup).not.toContain('aria-hidden')
    expect(markup).toContain('width="96"')
  })
})

function part() {
  return { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 }
}

function stage(markCount = 0) {
  const cast = { body: part(), base: part(), head: part(), eyes: part(), leftEye: part(), rightEye: part() }
  const marks = Array.from({ length: markCount }, () => ({ x: 0, y: 0, rotation: 0, scale: 1, opacity: 1 }))
  return { cast, marks }
}

type Stage = ReturnType<typeof stage>

function marksOf(act: MascotAct): number {
  if (act === 'thinking') return 3
  return act !== 'greeting' && marks[act] ? 1 : 0
}

const step = 1 / 250
/** The fastest strike or blink stays below these; a snap back to rest does not. */
const stepLimits = { x: 10, y: 10, rotation: 3.2, scaleX: 0.03, scaleY: 0.18, scale: 0.12, opacity: 0.16 }

/** A mark that has faded out may move freely. */
function visibleValues({ cast, marks }: Stage): Map<string, number> {
  const values = new Map<string, number>()
  for (const [name, target] of Object.entries(cast))
    for (const [property, value] of Object.entries(target)) values.set(`${name}.${property}`, value)
  marks.forEach((mark, index) => {
    values.set(`mark${index}.opacity`, mark.opacity)
    if (mark.opacity < 0.01) return
    for (const [property, value] of Object.entries(mark)) values.set(`mark${index}.${property}`, value)
  })
  return values
}

function jumpsBetween(before: Map<string, number>, after: Map<string, number>): string[] {
  return [...after].flatMap(([key, value]) => {
    const limit = stepLimits[key.split('.')[1] as keyof typeof stepLimits]
    const moved = Math.abs(value - (before.get(key) ?? value))
    return moved > limit ? [`${key} moved ${moved.toFixed(2)}`] : []
  })
}

function jumpsWithin(timeline: gsap.core.Timeline, actors: Stage, seconds: number): string[] {
  const jumps: string[] = []
  let before = visibleValues(actors)
  for (let time = 0; time <= seconds; time += step) {
    timeline.time(time)
    const after = visibleValues(actors)
    jumps.push(...jumpsBetween(before, after).map(jump => `${time.toFixed(2)}s ${jump}`))
    before = after
  }
  return jumps
}

const acts = [...(Object.keys(marks) as MascotMood[]), 'greeting'] as const

describe('mascotTimeline', () => {
  it.each(acts)('performs %s without snapping, loop seams included', act => {
    const actors = stage(marksOf(act))
    const timeline = mascotTimeline(actors.cast, actors.marks, act)
    expect(jumpsWithin(timeline, actors, 25)).toEqual([])
    timeline.kill()
  })

  it.each(acts)('takes over from the middle of another act as %s', act => {
    const actors = stage()
    const strike = mascotTimeline(actors.cast, [], 'working')
    strike.time(0.6)
    expect(actors.cast.head.rotation).not.toBe(0)
    strike.kill()
    const next = mascotTimeline(actors.cast, [], act)
    expect(jumpsWithin(next, actors, 2)).toEqual([])
    next.kill()
  })

  it('ends one-shot acts, so they stop costing frames', () => {
    const finite = acts.filter(act => {
      const { cast, marks } = stage(marksOf(act))
      const timeline = mascotTimeline(cast, marks, act)
      const seconds = timeline.totalDuration()
      timeline.kill()
      return seconds < 10
    })
    expect(finite).toEqual(['stopping', 'done'])
  })

  it('keeps marks hidden until their cue', () => {
    const { cast, marks } = stage(1)
    mascotTimeline(cast, marks, 'question').kill()
    expect(marks[0]?.opacity).toBe(0)
  })
})

describe('createMascotActor', () => {
  const page = Object.assign(new EventTarget(), { hidden: false })
  let reportIntersection: (isIntersecting: boolean) => void
  const disconnect = vi.fn()
  let now = 1000

  function advance(seconds: number): void {
    now += seconds
    gsap.updateRoot(now)
  }

  function actorOnStage() {
    const parts = new Map<string, ReturnType<typeof part>>()
    const root = {
      querySelector: (selector: string) => {
        const target = { ...part(), svgOrigin: '' }
        parts.set(selector, target)
        return target
      },
      querySelectorAll: () => [],
    }
    const actor = createMascotActor(root as unknown as Element)
    const pose = () =>
      [...parts].map(([name, { x, y, rotation, scaleX, scaleY }]) => ({ name, x, y, rotation, scaleX, scaleY }))
    return { actor, pose }
  }

  beforeEach(() => {
    gsap.ticker.remove(gsap.updateRoot)
    advance(0)
    page.hidden = false
    disconnect.mockClear()
    vi.stubGlobal('document', page)
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          reportIntersection = isIntersecting => callback([{ isIntersecting }])
        }
        observe = vi.fn()
        disconnect = disconnect
      },
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    gsap.ticker.add(gsap.updateRoot)
  })

  it('performs only while on screen in a visible window', () => {
    const { actor, pose } = actorOnStage()
    actor.play('working')
    const rest = pose()
    advance(0.5)
    expect(pose()).toEqual(rest)

    reportIntersection(true)
    advance(0.5)
    const performing = pose()
    expect(performing).not.toEqual(rest)

    page.hidden = true
    page.dispatchEvent(new Event('visibilitychange'))
    advance(0.1)
    expect(pose()).toEqual(performing)

    page.hidden = false
    page.dispatchEvent(new Event('visibilitychange'))
    advance(0.1)
    expect(pose()).not.toEqual(performing)
    actor.dispose()
  })

  it('stops for good when disposed', () => {
    const { actor, pose } = actorOnStage()
    reportIntersection(true)
    actor.play('queued')
    advance(0.5)
    actor.dispose()
    const last = pose()
    page.dispatchEvent(new Event('visibilitychange'))
    advance(0.5)
    expect(pose()).toEqual(last)
    expect(disconnect).toHaveBeenCalledOnce()
  })
})
