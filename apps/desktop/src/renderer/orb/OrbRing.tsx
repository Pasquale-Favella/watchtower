import { ORB_RING, orbArcs, type OrbSegment } from '@/renderer/orb/chats-view'
import { ORB_TONE_TEXT } from '@/renderer/orb/tones'
import { cn } from '@/renderer/platform/lib/utils'

export function OrbRing({
  segments,
  badge,
}: {
  readonly segments: ReadonlyArray<OrbSegment>
  readonly badge: boolean
}) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 56 56"
      className={cn('absolute inset-0 size-full', badge ? '-rotate-15' : '-rotate-90')}
    >
      {orbArcs(segments, badge).map(({ tone, start, length }) => {
        const thin = tone === 'blue' || tone === 'quiet'
        return (
          <circle
            key={start}
            cx="28"
            cy="28"
            r={ORB_RING.radius}
            fill="none"
            stroke="currentColor"
            strokeWidth={thin ? 2.2 : 3.6}
            strokeLinecap="round"
            strokeDasharray={`${length} ${ORB_RING.circumference}`}
            strokeDashoffset={-start}
            className={cn(ORB_TONE_TEXT[tone], tone === 'blue' && 'opacity-60')}
          />
        )
      })}
    </svg>
  )
}
