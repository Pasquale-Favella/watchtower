import { Check, CircleArrowUp, Download, RefreshCw, RotateCw, TriangleAlert } from 'lucide-react'

import type { UpdateButtonIcon } from '@/renderer/features/updates/update-button'
import { cn } from '@/renderer/platform/lib/utils'

const RING_RADIUS = 14
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

/** The Update button's glyph: spinner while checking, a dot for an available update, a ring while downloading. */
export function UpdateStatusIcon({
  icon,
  progress,
}: {
  readonly icon: UpdateButtonIcon
  readonly progress: number | null
}): React.JSX.Element {
  if (icon === 'available') {
    return (
      <span className="relative grid size-4 place-items-center">
        <Download />
        <span
          aria-hidden="true"
          data-testid="update-badge"
          className="bg-primary ring-sidebar absolute -top-0.5 -right-0.5 size-1.5 rounded-full ring-2"
        />
      </span>
    )
  }
  if (icon === 'downloading' || (icon === 'working' && progress !== null)) {
    const value = Math.min(100, Math.max(0, progress ?? 0))
    return (
      <span className="relative grid size-8 place-items-center">
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 size-full -rotate-90"
          viewBox="0 0 32 32"
        >
          <circle cx="16" cy="16" r={RING_RADIUS} fill="none" className="stroke-current/20" strokeWidth="1.5" />
          <circle
            cx="16"
            cy="16"
            r={RING_RADIUS}
            fill="none"
            stroke="currentColor"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={RING_CIRCUMFERENCE * (1 - value / 100)}
            strokeLinecap="round"
            strokeWidth="1.5"
            className="transition-[stroke-dashoffset] duration-300 ease-out motion-reduce:transition-none"
          />
        </svg>
        <Download className="size-4" />
      </span>
    )
  }
  if (icon === 'downloaded') {
    return (
      <span className="relative grid size-4 place-items-center">
        <RotateCw />
        <span className="bg-primary text-primary-foreground ring-sidebar absolute -right-1 -bottom-1 grid size-2.5 place-items-center rounded-full ring-2">
          <Check className="size-2!" strokeWidth={3} />
        </span>
      </span>
    )
  }
  if (icon === 'everything') return <CircleArrowUp />
  if (icon === 'error') return <TriangleAlert className="text-destructive" />
  return (
    <RefreshCw
      className={cn((icon === 'checking' || icon === 'working') && 'animate-spin motion-reduce:animate-none')}
    />
  )
}
