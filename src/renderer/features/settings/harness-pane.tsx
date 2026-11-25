import { ChevronRight, RefreshCw } from 'lucide-react'
import { useMemo, useState } from 'react'

import { QueryErrorNotice } from '@/renderer/components/QueryErrorNotice'
import { Badge } from '@/renderer/components/ui/badge'
import { Button } from '@/renderer/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/renderer/components/ui/collapsible'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { summarizeHarnessUpdates } from '@/renderer/features/updates/update-everything'
import { useProvidersFocus } from '@/renderer/features/updates/use-providers-navigation'
import { useTick } from '@/renderer/shared/hooks/use-tick'
import { cn } from '@/renderer/shared/lib/utils'
import type { HarnessKind, HarnessSettingsMutation } from '@/shared/schemas/harness-settings.js'

import { HarnessDetail } from './harness-detail'
import { type ActionOutcome, useAction } from './harness-pane-hooks'
import { InlineError, KindIcon, ToneDot } from './harness-pane-parts'
import {
  formatLastChecked,
  groupHarnessEntries,
  type HarnessEntry,
  latestCheckedAt,
  mergeHarnessEntries,
  resolveSelectedKind,
  updateAllTooltip,
  updateCandidates,
} from './harness-state'
import { ConfirmRemove, PaneHeader } from './pane-parts'
import { useHarnessMaintenanceStore, useHarnessRowsStore, useHarnessSettingsStore } from './use-settings-store'

function ListRow({
  entry,
  selected,
  onSelect,
}: {
  readonly entry: HarnessEntry
  readonly selected: boolean
  readonly onSelect: () => void
}) {
  return (
    <li>
      <button
        type="button"
        aria-current={selected ? 'true' : undefined}
        onClick={onSelect}
        className={cn(
          'focus-visible:ring-ring/50 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none focus-visible:ring-3',
          selected ? 'bg-muted' : 'hover:bg-muted/50',
          entry.tone === 'not-installed' && 'opacity-70',
        )}
      >
        <KindIcon kind={entry.kind} accentColor={entry.accentColor} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[12.5px] font-medium">{entry.displayName}</span>
          {entry.version && (
            <span className="text-muted-foreground flex items-center gap-1 truncate text-[10.5px]">
              {entry.version}
              {entry.updateAvailable && (
                <Badge variant="secondary" className="h-4 px-1.5 text-[9.5px]">
                  Update
                </Badge>
              )}
            </span>
          )}
          {!entry.version && entry.updateAvailable && (
            <Badge variant="secondary" className="h-4 w-fit px-1.5 text-[9.5px]">
              Update
            </Badge>
          )}
        </span>
        <ToneDot tone={entry.tone} />
      </button>
    </li>
  )
}

/** Settings › Workspace › Providers: per-Harness configuration, status and updates. */
export function HarnessesPane(): React.JSX.Element {
  const harnessSettings = useHarnessSettingsStore()
  const maintenance = useHarnessMaintenanceStore()
  const rows = useHarnessRowsStore()
  const [selected, setSelected] = useState<HarnessKind | null>(null)
  const [moreOpen, setMoreOpen] = useState(false)
  const refreshAction = useAction()
  const checkAction = useAction()
  const updateAllAction = useAction()
  const now = useTick(30_000)
  useProvidersFocus(setSelected)

  const view = harnessSettings.settings.data
  const maintenanceRows = maintenance.rows.data
  const entries = useMemo(
    () => mergeHarnessEntries({ settings: view, rows, maintenance: maintenanceRows }),
    [view, rows, maintenanceRows],
  )
  const { detected, notInstalled } = groupHarnessEntries(entries)
  const selectedKind = resolveSelectedKind(selected, entries)
  const selectedEntry = entries.find(entry => entry.kind === selectedKind) ?? null
  const candidates = updateCandidates(entries)
  const checkedAt = latestCheckedAt(maintenanceRows)

  const patch = (change: HarnessSettingsMutation): Promise<ActionOutcome> => harnessSettings.update(change)
  const check = (kind: HarnessKind): Promise<ActionOutcome> => maintenance.check({ instanceId: kind })
  const update = (kind: HarnessKind): Promise<ActionOutcome> => maintenance.update({ instanceId: kind })
  // The same updates and the same outcome rules as "Update everything" in the sidebar.
  const updateAll = async (): Promise<ActionOutcome> => {
    const outcomes = await Promise.all(
      candidates.map(async entry => ({
        kind: entry.kind,
        result: await maintenance.update({ instanceId: entry.kind }),
      })),
    )
    const names = Object.fromEntries(entries.map(entry => [entry.kind, entry.displayName]))
    const { failures } = summarizeHarnessUpdates(outcomes, names)
    return failures.length === 0 ? { ok: true } : { ok: false, message: failures.join(' ') }
  }

  const selectedInMore = selectedEntry !== null && selectedEntry.tone === 'not-installed'

  return (
    <div className="flex flex-col gap-4">
      <PaneHeader
        title="Providers"
        subtitle="Configure the coding agents Watchtower can drive: where they run, their environment and models, and updates."
      />
      <div className="flex flex-wrap items-center gap-2">
        <TextTooltip
          label="Re-detect every Harness and re-check its status"
          trigger={
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={refreshAction.pending}
              onClick={() => void refreshAction.run(() => harnessSettings.refresh(undefined))}
            >
              <RefreshCw className={cn(refreshAction.pending && 'animate-spin')} />
              Refresh
            </Button>
          }
        />
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={checkAction.pending}
          onClick={() => void checkAction.run(() => maintenance.check({}))}
        >
          {checkAction.pending ? 'Checking…' : 'Check for updates'}
        </Button>
        {candidates.length === 0 ? (
          <TextTooltip
            label={updateAllTooltip(candidates)}
            trigger={
              <span>
                <Button type="button" variant="outline" size="xs" disabled>
                  Update all
                </Button>
              </span>
            }
          />
        ) : (
          <TextTooltip
            label={updateAllTooltip(candidates)}
            trigger={
              <span>
                <ConfirmRemove
                  label="Update all"
                  tone="default"
                  prompt={`Update ${candidates.length} ${candidates.length === 1 ? 'Harness' : 'Harnesses'}?`}
                  onConfirm={() => void updateAllAction.run(updateAll)}
                />
              </span>
            }
          />
        )}
        <span className="text-muted-foreground text-[11px]" aria-live="polite">
          {formatLastChecked(checkedAt, now)}
        </span>
      </div>
      <InlineError message={refreshAction.error ?? checkAction.error ?? updateAllAction.error} />
      <QueryErrorNotice error={harnessSettings.settings.error} hasData={view !== null} />
      {maintenance.rows.error && (
        <p role="status" className="text-muted-foreground text-[11px]">
          Version checks are unavailable right now.
        </p>
      )}

      {view === null && !harnessSettings.settings.error && (
        <p className="text-muted-foreground text-[11.5px]" role="status">
          Loading providers…
        </p>
      )}
      {view !== null && (
        <div className="grid grid-cols-[10.5rem_minmax(0,1fr)] gap-4">
          <nav aria-label="Providers" className="flex flex-col gap-2 self-start">
            <ul className="flex flex-col gap-0.5">
              {detected.map(entry => (
                <ListRow
                  key={entry.kind}
                  entry={entry}
                  selected={entry.kind === selectedKind}
                  onSelect={() => setSelected(entry.kind)}
                />
              ))}
            </ul>
            {notInstalled.length > 0 && (
              <Collapsible open={moreOpen || selectedInMore} onOpenChange={setMoreOpen}>
                <CollapsibleTrigger className="text-muted-foreground hover:text-foreground flex w-full items-center gap-1 px-2 py-1 text-[11px] font-medium">
                  <ChevronRight
                    className={cn('size-3 transition-transform', (moreOpen || selectedInMore) && 'rotate-90')}
                  />
                  More ({notInstalled.length})
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <ul className="flex flex-col gap-0.5">
                    {notInstalled.map(entry => (
                      <ListRow
                        key={entry.kind}
                        entry={entry}
                        selected={entry.kind === selectedKind}
                        onSelect={() => setSelected(entry.kind)}
                      />
                    ))}
                  </ul>
                </CollapsibleContent>
              </Collapsible>
            )}
          </nav>
          {selectedEntry && (
            <HarnessDetail
              key={selectedEntry.kind}
              entry={selectedEntry}
              encryptionAvailable={view.encryptionAvailable}
              onPatch={patch}
              onCheck={check}
              onUpdate={update}
            />
          )}
        </div>
      )}
    </div>
  )
}
