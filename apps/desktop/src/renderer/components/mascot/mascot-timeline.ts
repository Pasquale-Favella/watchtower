import gsap from 'gsap'

import type { MascotMood } from './WatchtowerMascot.js'

/** The greeting is a performance of the brand artwork, not a Task state, so it is not a mood. */
export type MascotAct = MascotMood | 'greeting'

export interface MascotCast {
  readonly body: gsap.TweenTarget
  readonly base: gsap.TweenTarget
  readonly head: gsap.TweenTarget
  readonly eyes: gsap.TweenTarget
  readonly leftEye: gsap.TweenTarget
  readonly rightEye: gsap.TweenTarget
}

type Timeline = gsap.core.Timeline

interface Performance {
  readonly intro?: Timeline
  /** Each must start and end in the rest pose, or its seam shows. */
  readonly loops?: readonly Timeline[]
}

type Performer = (cast: MascotCast, marks: gsap.TweenTarget[]) => Performance

const settleSeconds = 0.22
const hiddenMark = { opacity: 0, scale: 0.4 }
const restPose = { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 }

function sequence(vars: gsap.TimelineVars = {}): Timeline {
  return gsap.timeline({ ...vars, defaults: { ease: 'sine.inOut' } })
}

function loop(repeatDelay = 0): Timeline {
  return sequence({ repeat: -1, repeatDelay })
}

function blink(t: Timeline, { leftEye, rightEye }: MascotCast, at: number): void {
  t.to([leftEye, rightEye], { scaleY: 0.08, duration: 0.08, ease: 'power2.in' }, at).to(
    [leftEye, rightEye],
    { scaleY: 1, duration: 0.17, ease: 'power2.out' },
    at + 0.1,
  )
}

function glance(
  t: Timeline,
  { eyes, head }: MascotCast,
  at: number,
  hold: number,
  look: { readonly x: number; readonly y?: number; readonly tilt: number },
): void {
  const back = at + 0.2 + hold
  t.to(eyes, { x: look.x, y: look.y ?? 0, duration: 0.2, ease: 'power3.out' }, at)
    .to(head, { rotation: look.tilt, duration: 0.5, ease: 'power2.out' }, at + 0.08)
    .to(eyes, { x: 0, y: 0, duration: 0.26, ease: 'power2.inOut' }, back)
    .to(head, { rotation: 0, duration: 0.6, ease: 'power2.inOut' }, back + 0.06)
}

function hop(t: Timeline, { body, head }: MascotCast, at: number, height: number): void {
  const weight = height / 70
  t.to(body, { scaleX: 1 + 0.09 * weight, scaleY: 1 - 0.17 * weight, duration: 0.17, ease: 'power2.out' }, at)
    .to(
      body,
      { scaleX: 1 - 0.05 * weight, scaleY: 1 + 0.07 * weight, y: -height, duration: 0.21, ease: 'power2.out' },
      at + 0.17,
    )
    .to(body, { scaleX: 1, scaleY: 1, y: 0, duration: 0.18, ease: 'power2.in' }, at + 0.38)
    .to(body, { scaleX: 1 + 0.07 * weight, scaleY: 1 - 0.13 * weight, duration: 0.09, ease: 'power2.out' }, at + 0.56)
    .to(body, { scaleX: 1, scaleY: 1, duration: 0.4, ease: 'back.out(2.2)' }, at + 0.65)
    .to(head, { y: 14 * weight, duration: 0.17, ease: 'power2.out' }, at + 0.06)
    .to(head, { y: -16 * weight, duration: 0.26, ease: 'power2.out' }, at + 0.24)
    .to(head, { y: 26 * weight, duration: 0.18, ease: 'power2.in' }, at + 0.5)
    .to(head, { y: 0, duration: 0.42, ease: 'back.out(2)' }, at + 0.68)
}

/** The three layers have unrelated lengths, so together they do not visibly repeat. */
function idleLife(cast: MascotCast): readonly Timeline[] {
  const breathing = loop()
    .to(cast.base, { scaleX: 0.994, scaleY: 1.022, duration: 1.7 }, 0)
    .to(cast.head, { y: -13, duration: 1.7 }, 0.14)
    .to(cast.base, { scaleX: 1, scaleY: 1, duration: 2 }, 1.8)
    .to(cast.head, { y: 0, duration: 2 }, 1.94)

  const blinks = loop(1.3)
  for (const at of [1.6, 5.2, 5.55, 9.4, 12.1, 17.3]) blink(blinks, cast, at)

  const glances = loop(2.2)
  glance(glances, cast, 2.9, 1.3, { x: -24, tilt: -3.5 })
  glance(glances, cast, 8.1, 0.7, { x: 22, y: -12, tilt: 4 })
  glance(glances, cast, 13.6, 1.9, { x: 10, y: -8, tilt: -6 })
  return [breathing, blinks, glances]
}

function greet(cast: MascotCast): Timeline {
  const { body, head, eyes, leftEye } = cast
  const t = sequence()
  hop(t, cast, 0.15, 46)
  t.to(eyes, { x: -14, duration: 0.24, ease: 'power3.out' }, 1.15)
    .to(body, { rotation: -3, duration: 0.5, ease: 'power2.out' }, 1.2)
    .to(head, { rotation: -10, y: -22, duration: 0.5, ease: 'back.out(1.8)' }, 1.25)
    .to(leftEye, { scaleY: 0.09, duration: 0.1, ease: 'power2.in' }, 1.6)
    .to(leftEye, { scaleY: 1, duration: 0.22, ease: 'power2.out' }, 1.86)
    .to(eyes, { x: 0, duration: 0.35 }, 2.2)
    .to(body, { rotation: 0, duration: 0.6 }, 2.25)
    .to(head, { rotation: 0, y: 0, duration: 0.7, ease: 'back.inOut(1.4)' }, 2.3)
  return t
}

const performers: Record<MascotAct, Performer> = {
  greeting: cast => ({ intro: greet(cast), loops: idleLife(cast) }),

  idle: cast => ({ loops: idleLife(cast) }),

  queued: cast => {
    const t = loop(0.7)
    glance(t, cast, 0, 0.55, { x: -34, tilt: -5 })
    for (const at of [1.3, 1.62]) {
      t.to(cast.body, { y: -34, rotation: -4, duration: 0.15, ease: 'power2.out' }, at).to(
        cast.body,
        { y: 0, rotation: 0, duration: 0.15, ease: 'power2.in' },
        at + 0.15,
      )
    }
    t.to(cast.body, { scaleX: 1.04, scaleY: 0.93, duration: 0.08, ease: 'power2.out' }, 1.92).to(
      cast.body,
      { scaleX: 1, scaleY: 1, duration: 0.36, ease: 'back.out(2)' },
      2,
    )
    blink(t, cast, 2.5)
    return { loops: [t] }
  },

  starting: cast => {
    const lids = [cast.leftEye, cast.rightEye]
    const intro = sequence()
      .to(lids, { scaleY: 0.06, duration: 0.12, ease: 'power2.in' }, 0)
      .to(lids, { scaleY: 1.18, duration: 0.3, ease: 'power2.out' }, 0.3)
      .to(lids, { scaleY: 1, duration: 0.3 }, 0.95)
    hop(intro, cast, 0.24, 70)
    const revving = loop(0.5)
      .to(cast.body, { scaleX: 1.05, scaleY: 0.91, duration: 0.24, ease: 'power2.out' }, 0)
      .to(cast.body, { scaleX: 0.98, scaleY: 1.04, duration: 0.2 }, 0.24)
      .to(cast.body, { scaleX: 1, scaleY: 1, duration: 0.4, ease: 'back.out(2)' }, 0.44)
      .to(cast.head, { y: -22, duration: 0.22, ease: 'power2.out' }, 0.32)
      .to(cast.head, { y: 0, duration: 0.42, ease: 'back.out(2)' }, 0.56)
    blink(revving, cast, 1.15)
    return { intro, loops: [revving] }
  },

  working: (cast, marks) => {
    const { body, head } = cast
    const lids = [cast.leftEye, cast.rightEye]
    const t = loop(0.35)
    for (const { at, force } of [
      { at: 0, force: 1 },
      { at: 0.86, force: 0.8 },
    ]) {
      const impact = at + 0.38
      t.to(head, { rotation: -12 * force, y: -24 * force, duration: 0.27, ease: 'power2.out' }, at)
        .to(head, { rotation: 15 * force, y: 62 * force, duration: 0.11, ease: 'power2.in' }, at + 0.27)
        .to(body, { scaleX: 1 + 0.08 * force, scaleY: 1 - 0.17 * force, duration: 0.09, ease: 'power2.out' }, impact)
        .to(lids, { scaleY: 0.35, duration: 0.07 }, impact - 0.03)
        .to(marks, { opacity: 1, scale: 0.7 + 0.4 * force, duration: 0.1, ease: 'power2.out' }, impact - 0.02)
        .to(marks, { opacity: 0, y: -46, rotation: 45, duration: 0.3, ease: 'power1.in' }, impact + 0.1)
        .set(marks, { ...hiddenMark, y: 0, rotation: 0 }, impact + 0.41)
        .to(lids, { scaleY: 1, duration: 0.18, ease: 'power2.out' }, impact + 0.1)
        .to(body, { scaleX: 1, scaleY: 1, duration: 0.36, ease: 'back.out(2)' }, impact + 0.09)
        .to(head, { rotation: 0, y: 0, duration: 0.42, ease: 'back.out(1.7)' }, impact + 0.05)
    }
    blink(t, cast, 1.95)
    return { loops: [t] }
  },

  thinking: (cast, marks) => {
    const { head, eyes } = cast
    const t = loop(0.3)
      .to(eyes, { x: 25, y: -25, duration: 0.3, ease: 'power3.out' }, 0)
      .to(head, { rotation: -10, y: -22, duration: 0.7, ease: 'back.out(1.4)' }, 0.08)
      .to(marks, { opacity: 1, scale: 1, duration: 0.34, stagger: 0.2, ease: 'back.out(2)' }, 0.3)
      .to(eyes, { x: -4, y: -28, duration: 0.5 }, 1.5)
      .to(head, { rotation: -6, y: -12, duration: 0.8 }, 1.55)
      .to(marks, { ...hiddenMark, duration: 0.24, stagger: 0.12, ease: 'power2.in' }, 2.3)
      .to(eyes, { x: 0, y: 0, duration: 0.35 }, 2.6)
      .to(head, { rotation: 0, y: 0, duration: 0.6 }, 2.66)
    blink(t, cast, 2.62)
    return { loops: [t] }
  },

  stopping: ({ body, head, leftEye, rightEye }) => ({
    intro: sequence()
      .to(body, { y: -26, scaleX: 0.97, scaleY: 1.03, duration: 0.26, ease: 'power2.out' }, 0)
      .to(body, { y: 0, scaleX: 1.06, scaleY: 0.84, duration: 0.95 }, 0.28)
      .to([leftEye, rightEye], { scaleY: 0.48, duration: 0.8 }, 0.4)
      .to(head, { y: 34, rotation: 5, duration: 0.9 }, 0.5)
      .to(head, { y: 24, rotation: 4, duration: 0.6 }, 1.42),
  }),

  approval: (cast, marks) => {
    const { head, eyes } = cast
    const t = loop(1.5)
    hop(t, cast, 0, 64)
    t.to(eyes, { y: -14, duration: 0.2, ease: 'power3.out' }, 0.95)
      .to(head, { rotation: 9, y: 40, duration: 0.2, ease: 'power2.inOut' }, 1.14)
      .to(head, { rotation: -2, y: -6, duration: 0.22 }, 1.34)
      .to(head, { rotation: 6, y: 26, duration: 0.18 }, 1.56)
      .to(head, { rotation: 0, y: 0, duration: 0.42, ease: 'back.out(1.8)' }, 1.74)
      .to(eyes, { y: 0, duration: 0.3 }, 2.3)
    if (marks.length > 0)
      t.to(marks, { opacity: 1, scale: 1, duration: 0.25, stagger: 0.22, ease: 'power2.out' }, 0.7).to(
        marks,
        { ...hiddenMark, duration: 0.35, stagger: 0.12, ease: 'power2.in' },
        2.1,
      )
    blink(t, cast, 2.3)
    return { loops: [t] }
  },

  question: (cast, marks) => {
    const lids = [cast.leftEye, cast.rightEye]
    const intro = sequence().to(marks, { opacity: 1, scale: 1, duration: 0.4, ease: 'back.out(2.2)' }, 0)
    const t = loop(1.2)
      .to(lids, { scaleY: 1.22, duration: 0.2, ease: 'power2.out' }, 0)
      .to(cast.head, { rotation: -11, y: -24, duration: 0.5, ease: 'back.out(1.8)' }, 0.06)
      .to(marks, { rotation: 11, y: -16, duration: 0.22, ease: 'power2.out' }, 0.16)
      .to(marks, { rotation: -7, y: 0, duration: 0.24 }, 0.38)
      .to(marks, { rotation: 0, duration: 0.4, ease: 'back.out(2)' }, 0.62)
      .to(lids, { scaleY: 1, duration: 0.24 }, 1.25)
      .to(cast.head, { rotation: 0, y: 0, duration: 0.55, ease: 'power2.inOut' }, 1.3)
    blink(t, cast, 2.3)
    return { intro, loops: [t] }
  },

  alert: (cast, marks) => {
    const { body, head } = cast
    const lids = [cast.leftEye, cast.rightEye]
    const intro = sequence().to(marks, { opacity: 1, scale: 1, duration: 0.3, ease: 'back.out(2.6)' }, 0)
    const t = loop(1.3)
      .to(body, { scaleX: 1.04, scaleY: 0.92, duration: 0.14, ease: 'power2.out' }, 0)
      .to(body, { scaleX: 1, scaleY: 1, duration: 0.16 }, 0.14)
      .to(body, { keyframes: { rotation: [0, -8, 7, -5, 3, 0], easeEach: 'sine.inOut' }, duration: 0.62 }, 0.14)
      .to(head, { keyframes: { rotation: [0, 4, -4, 3, -1, 0], easeEach: 'sine.inOut' }, duration: 0.66 }, 0.2)
      .to(lids, { scaleY: 1.2, duration: 0.12, ease: 'power2.out' }, 0.12)
      .to(marks, { y: -42, duration: 0.18, ease: 'power2.out' }, 0.18)
      .to(marks, { y: 0, duration: 0.42, ease: 'bounce.out' }, 0.36)
      .to(lids, { scaleY: 1, duration: 0.25 }, 0.95)
    blink(t, cast, 1.9)
    return { intro, loops: [t] }
  },

  delegating: (cast, marks) => {
    const { body, head, eyes } = cast
    const t = loop(0.7)
      .set(marks, { x: -755, y: 70 }, 0)
      .to(marks, { opacity: 1, scale: 1, duration: 0.24, ease: 'back.out(2)' }, 0.02)
      .to(eyes, { x: -30, duration: 0.2, ease: 'power3.out' }, 0)
      .to(head, { rotation: -10, y: -20, duration: 0.34, ease: 'power2.out' }, 0.05)
      .to(marks, { x: 0, duration: 0.76, ease: 'none' }, 0.4)
      .to(marks, { y: -205, duration: 0.38, ease: 'power2.out' }, 0.4)
      .to(marks, { y: 0, duration: 0.38, ease: 'power2.in' }, 0.78)
      .to(eyes, { x: 30, duration: 0.6 }, 0.48)
      .to(head, { rotation: 11, duration: 0.68 }, 0.54)
      .to(body, { scaleX: 1.02, scaleY: 0.96, duration: 0.14, ease: 'power2.out' }, 0.34)
      .to(body, { scaleX: 1, scaleY: 1, duration: 0.4, ease: 'back.out(2)' }, 0.48)
      .to(marks, { scale: 1.3, duration: 0.1, ease: 'power2.out' }, 1.16)
      .to(marks, { ...hiddenMark, duration: 0.26, ease: 'power2.in' }, 1.42)
      .to(eyes, { x: 0, duration: 0.3 }, 1.7)
      .to(head, { rotation: 0, y: 0, duration: 0.55, ease: 'power2.inOut' }, 1.74)
    blink(t, cast, 1.75)
    return { loops: [t] }
  },

  done: cast => {
    const lids = [cast.leftEye, cast.rightEye]
    const intro = sequence()
    hop(intro, cast, 0, 78)
    intro
      .to(lids, { scaleY: 0.35, duration: 0.18 }, 0.2)
      .to(cast.head, { rotation: -6, duration: 0.4, ease: 'back.out(1.8)' }, 0.9)
      .to(cast.head, { rotation: 0, duration: 0.5 }, 1.5)
      .to(lids, { scaleY: 0.83, duration: 0.4 }, 1.5)
    return { intro }
  },
}

/** Eases to the rest pose first, so an act can take over from another at any moment. Distances use viewBox units. */
export function mascotTimeline(cast: MascotCast, marks: gsap.TweenTarget[], act: MascotAct): Timeline {
  for (const mark of marks) gsap.set(mark, hiddenMark)
  const { intro, loops = [] } = performers[act](cast, marks)
  const t = gsap
    .timeline({ paused: true })
    .to(Object.values(cast), { ...restPose, duration: settleSeconds, ease: 'power2.out' }, 0)
  if (intro) t.add(intro, settleSeconds)
  const loopStart = t.duration()
  for (const part of loops) t.add(part, loopStart)
  return t
}
