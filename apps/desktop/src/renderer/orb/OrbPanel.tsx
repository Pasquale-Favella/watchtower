import { ExternalLink, EyeOff, Power, RefreshCw } from 'lucide-react'

import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { Button } from '@/renderer/components/ui/button'
import { Card, CardContent, CardFooter, CardHeader } from '@/renderer/components/ui/card'
import { Skeleton } from '@/renderer/components/ui/skeleton'
import { OrbNow } from '@/renderer/orb/OrbNow'
import { OrbSpend } from '@/renderer/orb/OrbSpend'
import { Empty, IconAction, Slot } from '@/renderer/orb/panel-parts'
import { useOrbPanelStore } from '@/renderer/orb/panel-store'
import { FADE_IN } from '@/renderer/orb/panel-styles'
import { remoteData, remoteErrorMessage } from '@/renderer/platform/lib/remote'
import { cn } from '@/renderer/platform/lib/utils'
import { displayShortcutForAction } from '@/renderer/platform/shortcuts'

/** The main process decides when this first-close note shows. */
const BACKGROUNDED_PEEK = 'Still watching in the background'

export function OrbPanel({ className }: { className?: string }) {
  const {
    currency,
    formatUsd,
    peek,
    today: todayQuery,
    recent: recentQuery,
    scanning,
    scanPending,
    scanCommandError,
    startScan,
    orbControls,
    view,
    showView,
    waiting,
    ready,
  } = useOrbPanelStore()
  const today = remoteData(todayQuery)
  // A settled slice with nothing to show (no ledger yet) shows a dash, never a skeleton that would not resolve.
  const todaySettled = todayQuery._tag !== 'Loading'
  const loadError = remoteErrorMessage(recentQuery) ?? remoteErrorMessage(todayQuery)

  return (
    <Card
      className={cn(
        'border-border bg-card gap-0 overflow-hidden rounded-xl border shadow-xl ring-0 [--card-spacing:0px]',
        className,
      )}
    >
      <CardHeader className="border-border flex flex-row items-start justify-between gap-2 border-b px-4 pt-3 pb-3!">
        <div className="flex min-w-0 flex-col">
          <p className="text-muted-foreground text-[11px] font-medium tracking-wider uppercase">Today</p>
          <Slot className="mt-1 h-[26px]">
            {today ? (
              <span
                className={cn(
                  FADE_IN,
                  'text-primary truncate font-mono text-[26px] leading-none font-bold tracking-tight tabular-nums',
                )}
              >
                {formatUsd(today.kpis.cost)}
              </span>
            ) : todaySettled ? (
              <Empty />
            ) : (
              <Skeleton className="h-5 w-28" />
            )}
          </Slot>
          <Slot className="mt-1 h-4">
            {today ? (
              <small className={cn(FADE_IN, 'text-muted-foreground truncate text-[10.5px]')}>
                {today.kpis.sessions.toLocaleString('en-US')} session{today.kpis.sessions === 1 ? '' : 's'} ·{' '}
                {today.kpis.calls.toLocaleString('en-US')} calls
              </small>
            ) : todaySettled ? null : (
              <Skeleton className="h-3 w-32" />
            )}
          </Slot>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2.5">
          <div className="flex items-center gap-0.5">
            <IconAction label="Scan now" onClick={() => startScan(undefined)} disabled={scanning || scanPending}>
              <RefreshCw className={cn((scanning || scanPending) && 'animate-spin')} />
            </IconAction>
            <IconAction
              label={`Hide orb · ${displayShortcutForAction('summonOrb')} brings it back`}
              onClick={orbControls.hide}
            >
              <EyeOff />
            </IconAction>
            <IconAction label="Quit Watchtower" onClick={orbControls.quit}>
              <Power />
            </IconAction>
          </div>
          <SegTabs
            aria-label="Panel view"
            value={view}
            onChange={next => showView(next === 'now' ? 'now' : 'spend')}
            options={[
              { value: 'now', label: waiting > 0 ? `Now ${waiting}` : 'Now' },
              { value: 'spend', label: 'Spend' },
            ]}
          />
        </div>
      </CardHeader>

      <CardContent className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-4 py-3">
        {scanCommandError && (
          <p role="alert" className="text-destructive text-[11px]">
            {scanCommandError}
          </p>
        )}
        {view === 'now' ? (
          <OrbNow />
        ) : (
          <OrbSpend
            recentQuery={recentQuery}
            loadError={loadError}
            currency={currency}
            formatUsd={formatUsd}
            onOpenOverview={() => orbControls.openApp('overview')}
          />
        )}
      </CardContent>

      <CardFooter className="border-border justify-between gap-2 px-3 py-2">
        <p className="text-muted-foreground min-w-0 truncate pl-1 text-[11px]">
          {peek ? BACKGROUNDED_PEEK : ready > 0 ? `${ready} ready for you` : null}
        </p>
        <Button size="sm" className="shrink-0" onClick={() => orbControls.openApp()}>
          Open Watchtower
          <ExternalLink data-icon="inline-end" />
        </Button>
      </CardFooter>
    </Card>
  )
}
