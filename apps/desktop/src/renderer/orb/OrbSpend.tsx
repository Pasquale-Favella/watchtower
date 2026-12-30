import type { OverviewPayload } from '@watchtower/shared/schemas/overview'

import { SkeletonBars } from '@/renderer/components/blocks/skeletons'
import { Button } from '@/renderer/components/ui/button'
import { Skeleton } from '@/renderer/components/ui/skeleton'
import { DailySpendChart } from '@/renderer/features/overview/public'
import { formatChartDate, formatChartValue, spendTrend } from '@/renderer/features/overview/public'
import { orbControls } from '@/renderer/orb/native-shell'
import { Empty, Slot } from '@/renderer/orb/panel-parts'
import { FADE_IN, LABEL } from '@/renderer/orb/panel-styles'
import { type Remote, remoteData } from '@/renderer/platform/lib/remote'
import { cn } from '@/renderer/platform/lib/utils'

export function OrbSpend({
  recentQuery,
  loadError,
  currency,
  formatUsd,
}: {
  readonly recentQuery: Remote<OverviewPayload | null>
  readonly loadError: string | null
  readonly currency: Parameters<typeof formatChartValue>[1]
  readonly formatUsd: (value: number) => string
}) {
  const recent = remoteData(recentQuery)
  const recentSettled = recentQuery._tag !== 'Loading'
  const trend = recent ? spendTrend(recent.daily) : null
  if (loadError !== null && recent === null)
    return (
      <p
        className="text-muted-foreground grid h-full place-items-center text-center text-[11.5px]"
        title={loadError ?? undefined}
      >
        Couldn&apos;t load spend data — open Watchtower for details.
      </p>
    )
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <div className="min-w-0">
          <p className={LABEL}>Last 30 days</p>
          <Slot className="mt-0.5 h-6">
            {recent ? (
              <p className={cn(FADE_IN, 'text-foreground truncate font-mono text-[16px] font-semibold tabular-nums')}>
                {formatUsd(recent.kpis.cost)}
                {trend !== null && (
                  <span
                    className={cn(
                      'ml-1.5 font-sans text-[11px] font-medium',
                      trend >= 0 ? 'text-muted-foreground' : 'text-primary',
                    )}
                  >
                    {trend >= 0 ? '+' : ''}
                    {Math.round(trend * 100)}% wk
                  </span>
                )}
              </p>
            ) : recentSettled ? (
              <Empty />
            ) : (
              <Skeleton className="h-4 w-20" />
            )}
          </Slot>
        </div>
        <div className="min-w-0">
          <p className={LABEL}>Via local models</p>
          <Slot className="mt-0.5 h-6">
            {recent ? (
              <p className={cn(FADE_IN, 'text-foreground truncate font-mono text-[16px] font-semibold tabular-nums')}>
                {formatUsd(recent.kpis.savingsUSD)}
              </p>
            ) : recentSettled ? (
              <Empty />
            ) : (
              <Skeleton className="h-4 w-16" />
            )}
          </Slot>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between">
          <p className={LABEL}>Spend over time</p>
          <Button
            variant="link"
            size="xs"
            className="h-auto px-0 text-[11px]"
            onClick={() => orbControls.openApp('overview')}
          >
            See overview ›
          </Button>
        </div>
        {/* The chart takes the remaining height, so it can never push the footer. */}
        <div className="relative mt-1 min-h-0 flex-1">
          {recent === null && !recentSettled ? (
            <SkeletonBars className="absolute inset-0" />
          ) : recent === null || recent.daily.length === 0 ? (
            <p className="text-muted-foreground grid h-full place-items-center text-[11.5px]">No spend yet.</p>
          ) : (
            <DailySpendChart
              data={recent.daily}
              formatDate={formatChartDate}
              formatValue={value => formatChartValue(value, currency)}
              className={cn(FADE_IN, 'absolute inset-0 aspect-auto h-full')}
            />
          )}
        </div>
      </div>
    </>
  )
}
