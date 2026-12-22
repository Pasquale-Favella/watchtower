import { useRouterState } from '@tanstack/react-router'
import type { OverviewPeriod } from '@watchtower/shared/schemas/overview'
import type { ReactNode } from 'react'

import { SegTabs } from '@/renderer/components/blocks/SegTabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { Separator } from '@/renderer/components/ui/separator'
import { SidebarTrigger } from '@/renderer/components/ui/sidebar'
import { CustomRangePicker } from '@/renderer/features/shell/CustomRangePicker'
import { useScopeStore } from '@/renderer/platform/hooks/use-scope-store'
import { DEFAULT_PERIOD_OPTIONS, PERIOD_LABELS } from '@/renderer/platform/lib/settings-constants'
import { buildScopeCaption, providerOptionsFromDetected } from '@/renderer/platform/lib/shell'
import { cn } from '@/renderer/platform/lib/utils'
import { sectionForPath } from '@/renderer/platform/navigation'
import { shortcutForAction } from '@/renderer/platform/shortcuts'

export function TopBarShell({
  title,
  scope,
  period,
  onPeriodChange,
  provider,
  providerLabel,
  providerOptions,
  onProviderSelect,
  children,
}: {
  title: ReactNode
  scope?: ReactNode
  period: string
  onPeriodChange: (value: string) => void
  provider: string
  providerLabel: string
  providerOptions: Array<{ value: string; label: string }>
  onProviderSelect: (value: string) => void
  children?: ReactNode
}) {
  return (
    <div data-slot="top-bar" className="titlebar-row border-border @container flex items-center gap-2.5 border-b">
      <SidebarTrigger />
      <Separator orientation="vertical" className="mr-1 hidden h-4 self-center! @lg:block" />
      <div className="hidden shrink-0 text-sm font-semibold tracking-tight whitespace-nowrap @lg:block">{title}</div>
      {scope !== undefined && (
        <span className="text-muted-foreground hidden min-w-0 truncate text-[11px] @3xl:block">{scope}</span>
      )}
      <div className="no-scrollbar -my-1 ml-auto flex min-w-0 items-center gap-2.5 overflow-x-auto p-1">
        <SegTabs aria-label="Period" options={DEFAULT_PERIOD_OPTIONS} value={period} onChange={onPeriodChange} />
        <Select
          value={provider}
          onValueChange={value => {
            if (value) onProviderSelect(value)
          }}
        >
          <SelectTrigger
            size="sm"
            className={cn(
              'border-border text-muted-foreground h-[25px] min-w-0 rounded-md px-2 text-[11px]',
              provider !== 'all' && 'text-foreground',
            )}
          >
            <SelectValue className="min-w-0">{providerLabel}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {providerOptions.map(option => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {children}
      </div>
    </div>
  )
}

export function TopBar() {
  const pathname = useRouterState({ select: s => s.location.pathname })
  const section = sectionForPath(pathname)
  const { period, customRange, provider, setPeriod, setProvider, setCustomRange, detectedProviders } = useScopeStore()

  const providerOptions = providerOptionsFromDetected(detectedProviders)
  const providerLabel = providerOptions.find(p => p.value === provider)?.label ?? provider
  const periodLabel = customRange ? `${customRange.since} → ${customRange.until}` : (PERIOD_LABELS[period] ?? period)
  const scope = buildScopeCaption(periodLabel, providerLabel)

  return (
    <TopBarShell
      title={shortcutForAction(section)?.label ?? section}
      scope={scope}
      period={period}
      onPeriodChange={value => setPeriod(value as OverviewPeriod)}
      provider={provider}
      providerLabel={providerLabel}
      providerOptions={providerOptions}
      onProviderSelect={setProvider}
    >
      <CustomRangePicker value={customRange} onApply={setCustomRange} onClear={() => setCustomRange(null)} />
    </TopBarShell>
  )
}
