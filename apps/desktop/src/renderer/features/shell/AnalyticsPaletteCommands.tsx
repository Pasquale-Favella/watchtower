import type { SearchHit } from '@watchtower/shared/schemas/views'
import { CalendarRange, Layers, MessageSquare, RefreshCw, SquareTerminal } from 'lucide-react'

import { SECTION_ICONS } from '@/renderer/features/shell/section-icons'
import { usePaletteCommands, usePaletteQuery } from '@/renderer/platform/hooks/use-palette-commands'
import { usePaletteStore } from '@/renderer/platform/hooks/use-palette-store'
import { useScopeStore } from '@/renderer/platform/hooks/use-scope-store'
import { usePaletteSearch } from '@/renderer/platform/hooks/use-search'
import { PALETTE_ORDER, type PaletteAction, type PaletteGroup } from '@/renderer/platform/lib/palette'
import { remoteData, remoteErrorMessage } from '@/renderer/platform/lib/remote'
import { DEFAULT_PERIOD_OPTIONS, PERIOD_LABELS } from '@/renderer/platform/lib/settings-constants'
import { providerOptionsFromDetected } from '@/renderer/platform/lib/shell'
import { navigateToSection, navigateToSession } from '@/renderer/platform/navigation'
import { displayShortcutForAction, NAV_SECTIONS, shortcutForAction } from '@/renderer/platform/shortcuts'

/** Settings is an app-wide command. */
const SECTION_ACTIONS: readonly PaletteAction[] = NAV_SECTIONS.filter(section => section !== 'settings').map(
  section => ({
    id: `analytics:section:${section}`,
    label: shortcutForAction(section)?.label ?? section,
    icon: SECTION_ICONS[section],
    // The id matches spellings the label splits, such as `pullrequests`.
    keywords: [section],
    shortcut: displayShortcutForAction(section),
    run: () => navigateToSection(section),
  }),
)

function sessionCommand(hit: SearchHit): PaletteAction {
  return {
    id: `analytics:session:${hit.sessionId}:${hit.timestamp}:${hit.kind}:${hit.snippet}`,
    label: hit.snippet,
    detail: hit.project,
    icon: hit.kind === 'bash' ? <SquareTerminal /> : <MessageSquare />,
    run: () => navigateToSession(hit.sessionId),
  }
}

/** Mounted while an Analytics route is active. */
export function AnalyticsPaletteCommands(): null {
  const { refreshScan } = usePaletteStore()
  const { open, text, actionsOnly } = usePaletteQuery()
  const { period, customRange, provider, detectedProviders, setPeriod, setProvider } = useScopeStore()
  const search = usePaletteSearch(open && !actionsOnly, text)
  const hits = remoteData(search.remote)
  const searchError = remoteErrorMessage(search.remote)
  const searchStatus = searchError ?? (hits ? undefined : 'Searching sessions…')

  const groups: PaletteGroup[] = [
    { id: 'analytics:sections', heading: 'Sections', commands: SECTION_ACTIONS },
    {
      id: 'analytics:actions',
      heading: 'Analytics',
      commands: [
        {
          id: 'analytics:period',
          label: 'Change period',
          icon: <CalendarRange />,
          keywords: ['date', 'range', 'time'],
          placeholder: 'Choose a period…',
          groups: [
            {
              id: 'analytics:periods',
              heading: 'Period',
              commands: DEFAULT_PERIOD_OPTIONS.map(option => ({
                id: `analytics:period:${option.value}`,
                label: PERIOD_LABELS[option.value] ?? option.label,
                icon: <CalendarRange />,
                keywords: [option.label],
                current: customRange === null && option.value === period,
                run: () => setPeriod(option.value as typeof period),
              })),
            },
          ],
        },
        {
          id: 'analytics:provider',
          label: 'Filter by provider',
          icon: <Layers />,
          keywords: ['agent', 'source'],
          placeholder: 'Choose a provider…',
          groups: [
            {
              id: 'analytics:providers',
              heading: 'Provider',
              commands: providerOptionsFromDetected(detectedProviders).map(option => ({
                id: `analytics:provider:${option.value}`,
                label: option.label,
                icon: <Layers />,
                current: option.value === provider,
                run: () => setProvider(option.value),
              })),
            },
          ],
        },
        {
          id: 'analytics:refresh',
          label: 'Refresh',
          icon: <RefreshCw />,
          keywords: ['scan', 'reload'],
          shortcut: displayShortcutForAction('refresh'),
          run: () => refreshScan(undefined),
        },
      ],
    },
    ...(search.active
      ? [
          {
            id: 'analytics:sessions',
            heading: 'Sessions',
            kind: 'results' as const,
            matched: true,
            commands: (hits ?? []).map(sessionCommand),
            status: searchStatus,
          },
        ]
      : []),
  ]
  usePaletteCommands('analytics', PALETTE_ORDER.vertical, groups)
  return null
}
