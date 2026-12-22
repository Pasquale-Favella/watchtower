import type { ReactNode } from 'react'

import { Skeleton } from '@/renderer/components/ui/skeleton'
import { cn } from '@/renderer/platform/lib/utils'

import { slotKeys } from '../../platform/lib/occurrence-keys'

const BAR_HEIGHTS = [38, 62, 46, 74, 52, 86, 64, 92, 58, 78, 48, 68, 42, 58]
const BAR_SLOTS = BAR_HEIGHTS.map((height, slot) => ({ key: `bar-${slot}`, height }))

/**
 * The inner `contents` div has no box, so `className` (flex, gap, borders) applies to the skeleton children. Keep them
 * plain decorative markup.
 */
export function LoadingRegion({
  label,
  className,
  children,
}: {
  label: string
  className?: string
  children: ReactNode
}) {
  return (
    <div role="status" className={className}>
      <span className="sr-only">{label}</span>
      <div className="contents" aria-hidden="true">
        {children}
      </div>
    </div>
  )
}

export function SkeletonCard({
  title = true,
  className,
  children,
}: {
  title?: boolean
  className?: string
  children?: ReactNode
}) {
  return (
    <div className={cn('border-border bg-card rounded-lg border p-3.5', className)}>
      {title && (
        <div className="mb-3 flex items-center justify-between gap-4">
          <Skeleton className="h-3.5 w-32" />
          <Skeleton className="h-3 w-16" />
        </div>
      )}
      {children}
    </div>
  )
}

export function SkeletonMetricCard() {
  return (
    <div className="border-border bg-card rounded-lg border p-3">
      <Skeleton className="h-3 w-14" />
      <Skeleton className="mt-2 h-5 w-20" />
    </div>
  )
}

export function SkeletonLines({ lines = 3 }: { lines?: number }) {
  return (
    <div className="flex flex-col gap-2.5" aria-hidden="true">
      {slotKeys('line', lines).map((key, i) => (
        <Skeleton key={key} className={cn('h-3', i === lines - 1 && 'w-3/5')} />
      ))}
    </div>
  )
}

/** Needs a fixed height (e.g. `h-40`). */
export function SkeletonBars({ className }: { className?: string }) {
  return (
    <div className={cn('flex items-end gap-1.5', className)} aria-hidden="true">
      {BAR_SLOTS.map(({ key, height }) => (
        <Skeleton key={key} style={{ height: `${height}%` }} className="w-full rounded-[3px]" />
      ))}
    </div>
  )
}

/** A fragment, so the caller's LoadingRegion flex applies to each pill. The height matches the real pill. */
export function SkeletonPills() {
  return (
    <>
      <Skeleton className="h-8 w-36 rounded-full" />
      <Skeleton className="h-8 w-44 rounded-full" />
      <Skeleton className="h-8 w-28 rounded-full" />
    </>
  )
}

export function SkeletonRows({ rows = 7, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn('flex flex-col', className)} aria-hidden="true">
      {slotKeys('row', rows).map(key => (
        <div key={key} className="border-border flex items-center gap-3 border-t py-2.5 first:border-t-0">
          <Skeleton className="h-3.5 w-2/5" />
          <Skeleton className="h-3 w-16" />
          <Skeleton className="ml-auto h-3 w-20" />
        </div>
      ))}
    </div>
  )
}

const CODE_LINE_WIDTHS = ['w-3/5', 'w-4/5', 'w-2/5', 'w-11/12', 'w-1/2', 'w-3/4', 'w-1/3', 'w-2/3']

/** Matches the 20px rhythm of the text-[11px] leading-5 rows. */
export function SkeletonCode({ lines = 12, className }: { lines?: number; className?: string }) {
  return (
    <div className={cn('flex flex-col gap-2.5', className)} aria-hidden="true">
      {slotKeys('line', lines).map((key, i) => (
        <div key={key} className="flex items-center gap-3">
          <Skeleton className="h-2.5 w-5 shrink-0" />
          <Skeleton className={cn('h-2.5', CODE_LINE_WIDTHS[i % CODE_LINE_WIDTHS.length])} />
        </div>
      ))}
    </div>
  )
}

export function SkeletonPage({ className }: { className?: string }) {
  return <Skeleton className={cn('mx-auto aspect-[1/1.414] w-full max-w-[420px] rounded-sm', className)} />
}
