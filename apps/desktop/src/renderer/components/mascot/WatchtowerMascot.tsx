import { Fragment, use, useId } from 'react'
import type { IconBaseProps } from 'react-icons'

import { useMotionEnabled } from '@/renderer/platform/lib/motion'

import { dressedMascotArt, mascotArt, mascotViewBox, staticMascotArt } from './mascot-art.js'
import { type MascotCharacter, MascotCharacterContext } from './mascot-character.js'
import { Headset, HeadsetMask } from './mascot-headset.js'
import { useActPlayed, useMascotMotion } from './use-mascot-motion.js'

/** Sidebar rows map Task runtime state to a mood; the timeline uses `thinking` and `working` for live activity. */
export type MascotMood =
  | 'idle'
  | 'queued'
  | 'starting'
  | 'working'
  | 'thinking'
  | 'stopping'
  | 'approval'
  | 'question'
  | 'alert'
  | 'delegating'
  | 'done'

/** Below this many pixels the microphone is a smudge. */
const MICROPHONE_MIN_SIZE = 19

export interface WatchtowerMascotProps extends Omit<IconBaseProps, 'title'> {
  readonly mood: MascotMood
  /** Defaults to the one of `MascotCharacterContext`. */
  readonly character?: MascotCharacter | undefined
  /** `once` plays the act for a moment, then holds its pose: for a mascot that is always on screen. */
  readonly motion?: 'loop' | 'once' | 'still'
  /** Accessible name; omit for decoration (aria-hidden). */
  readonly title?: string
}

function MoodMark({ mood }: { mood: MascotMood }): React.JSX.Element | null {
  switch (mood) {
    case 'thinking':
      return (
        <>
          <circle data-mascot-mark="" cx="950" cy="268" r="28" />
          <circle data-mascot-mark="" cx="1020" cy="196" r="36" />
          <circle data-mascot-mark="" cx="1095" cy="108" r="47" />
        </>
      )
    case 'working':
      return <path data-mascot-mark="" d="m1085 430 25 83 79 29 -79 26 -25 83 -26 -83 -79 -26 79 -29z" />
    case 'question':
    case 'alert':
      return (
        <text data-mascot-mark="" x="955" y="238" fontSize="350" fontFamily="system-ui, sans-serif" fontWeight="800">
          {mood === 'question' ? '?' : '!'}
        </text>
      )
    case 'delegating':
      return <circle data-mascot-mark="" cx="1050" cy="180" r="52" />
    case 'idle':
    case 'queued':
    case 'starting':
    case 'stopping':
    case 'approval':
    case 'done':
      return null
  }
}

function DirectorArt({
  mood,
  animated,
  microphone,
}: {
  readonly mood: MascotMood
  readonly animated: boolean
  readonly microphone: boolean
}): React.JSX.Element {
  const mask = useId()
  return (
    // Leaves room above the head for the band.
    <g transform="translate(94.5 143) scale(.86)">
      {dressedMascotArt(animated ? null : mood, face => (
        <>
          <HeadsetMask id={mask} microphone={microphone} />
          <g mask={`url(#${mask})`}>{face}</g>
          <Headset microphone={microphone} calling={mood === 'approval'} />
        </>
      ))}
    </g>
  )
}

export function WatchtowerMascot({
  mood,
  character,
  title,
  motion = 'loop',
  size = '1em',
  ...props
}: WatchtowerMascotProps): React.JSX.Element {
  const played = useActPlayed(mood, motion === 'once')
  const animated = useMotionEnabled() && motion !== 'still' && !played
  const inherited = use(MascotCharacterContext)
  const director = (character ?? inherited) === 'director'
  const root = useMascotMotion<SVGSVGElement>(mood, animated)
  return (
    <svg
      ref={root}
      viewBox={mascotViewBox}
      width={size}
      height={size}
      fill="currentColor"
      overflow="visible"
      {...props}
      data-mascot-mood={mood}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      {/* GSAP writes to these nodes, so switching motion on or off needs fresh ones. */}
      <Fragment key={animated ? 'animated' : 'still'}>
        {director ? (
          <DirectorArt
            mood={mood}
            animated={animated}
            microphone={typeof size === 'number' && size >= MICROPHONE_MIN_SIZE}
          />
        ) : animated ? (
          mascotArt
        ) : (
          staticMascotArt[mood]
        )}
        {/* The cups are wider than the head, so the mark moves aside. */}
        <g transform={director ? 'translate(80 0)' : undefined}>
          <MoodMark key={mood} mood={mood} />
        </g>
      </Fragment>
    </svg>
  )
}
