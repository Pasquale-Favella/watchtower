import {
  type HarnessDriver,
  type HarnessInstanceId,
  isDefaultInstanceId,
  isHarnessKind,
} from '@watchtower/shared/schemas/harness-drivers'
import { type HarnessKind, listHarnessInstances } from '@watchtower/shared/schemas/harness-settings'
import { LoaderCircle, Plus, RefreshCw, ServerCrash } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'

import { RemoteNotice } from '@/renderer/components/blocks/RemoteBoundary'
import { Button } from '@/renderer/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/renderer/components/ui/empty'
import { ScrollArea } from '@/renderer/components/ui/scroll-area'
import { Switch } from '@/renderer/components/ui/switch'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import {
  formatVersionLabel,
  type HarnessInstanceItem,
  instanceIconUrl,
  mergeHarnessInstances,
  resolveSelectedInstanceId,
  sortHarnessInstances,
  visibleHarnessInstances,
} from '@/renderer/features/harnesses/public'
import {
  useHarnessMaintenanceStore,
  useHarnessRowsStore,
  useHarnessSettingsStore,
} from '@/renderer/features/harnesses/public'
import {
  describeUpdateState,
  formatLastChecked,
  isUpdateInFlight,
  latestCheckedAt,
  updateAllTooltip,
  updateCandidates,
} from '@/renderer/features/updates/public'
import { summarizeHarnessUpdates } from '@/renderer/features/updates/public'
import { useProvidersFocus } from '@/renderer/features/updates/public'
import { useTick } from '@/renderer/platform/hooks/use-tick'
import { remoteData, remoteError, remoteErrorMessage } from '@/renderer/platform/lib/remote'
import { cn } from '@/renderer/platform/lib/utils'

import { AddHarnessDialog } from './harness-add-dialog'
import { registryAgentToRelease } from './harness-add-dialog-logic'
import { VersionAdvisoryButton } from './harness-advisory'
import { HarnessDetail } from './harness-detail'
import { type ActionOutcome, type SettingsWriteRequest, useAction, useSerialSettingsWrites } from './harness-pane-hooks'
import { InstanceIcon } from './harness-pane-parts'
import { ConfirmRemove } from './pane-parts'
import { useAcpRegistryUninstallStore, useHarnessInstallStore, useHarnessInstancesStore } from './use-settings-store'

const NO_DRIVERS: ReadonlySet<HarnessDriver> = new Set()
const MANAGED_RUNTIME_DRIVERS: ReadonlySet<HarnessDriver> = new Set<HarnessDriver>(['antigravity'])

// Ref callbacks that run when they are attached, so a render that attaches one has the DOM they act on.
/** Brings the selected row and the detail into view. Stacked layout: the detail is below the list; side by side it is already there. */
function revealSelection(group: HTMLElement | null): void {
  group?.querySelector('[data-provider-detail]')?.scrollIntoView({ block: 'nearest' })
  group?.querySelector('nav [aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' })
}
/** Moves focus to the selected row. */
function focusSelectedRow(list: HTMLElement | null): void {
  list?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus()
}

function ProviderListRow({
  item,
  selected,
  write,
  onSelect,
  onUpdate,
}: {
  readonly item: HarnessInstanceItem
  readonly selected: boolean
  readonly write: (request: SettingsWriteRequest) => Promise<ActionOutcome>
  readonly onSelect: () => void
  readonly onUpdate: (instanceId: HarnessInstanceId) => Promise<ActionOutcome>
}) {
  const enableAction = useAction({
    id: `harness-enable:${item.instanceId}`,
    title: `Could not change ${item.displayName}`,
  })
  const attention = item.tone === 'warning' || item.tone === 'error'
  const version = formatVersionLabel(item.version)
  const progress = isUpdateInFlight(item.updateState) ? describeUpdateState(item.updateState, item.displayName) : null
  // The row clamps the status to two lines; the tooltip on the row carries the whole diagnostic.
  const statusText = attention && item.detail ? `${item.headline} · ${item.detail}` : item.headline
  return (
    <li>
      <div
        className={cn(
          'group relative flex min-h-16 items-center gap-3 px-3 py-2.5 transition-colors',
          selected ? 'bg-foreground/[0.06]' : 'hover:bg-muted/25',
        )}
      >
        <TextTooltip
          label={statusText === item.headline ? null : `${item.displayName}\n${statusText}`}
          side="right"
          trigger={
            <button
              type="button"
              aria-label={`Select ${item.displayName}`}
              aria-pressed={selected}
              className="focus-visible:ring-ring absolute inset-0 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset"
              onClick={onSelect}
            />
          }
        />
        <div
          className={cn(
            'pointer-events-none flex min-w-0 flex-1 items-start gap-3 transition-opacity',
            !item.enabled && !selected && 'opacity-60 group-hover:opacity-100',
          )}
        >
          <InstanceIcon
            driver={item.driver}
            accentColor={item.accentColor}
            iconUrl={instanceIconUrl(item)}
            className="mt-0.5"
          />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className="text-foreground truncate text-[12.5px] font-medium">{item.displayName}</span>
              {version && (
                <code className="text-muted-foreground max-w-24 shrink-0 truncate text-[11px]">{version}</code>
              )}
              <VersionAdvisoryButton item={item} size="list" onUpdate={onUpdate} />
            </span>
            <span className="text-muted-foreground/80 mt-0.5 flex items-start gap-1.5 text-[11px] leading-normal">
              {attention && !progress && (
                <span
                  aria-hidden="true"
                  className={cn(
                    'mt-[0.4em] size-1.5 shrink-0 rounded-full',
                    item.tone === 'error' ? 'bg-destructive' : 'bg-amber-500',
                  )}
                />
              )}
              <span aria-live="polite" className="line-clamp-2 [overflow-wrap:anywhere]">
                {progress ?? statusText}
              </span>
            </span>
          </span>
        </div>
        <span className="relative flex shrink-0 items-center">
          <Switch
            checked={item.enabled}
            disabled={enableAction.pending}
            aria-label={`Enable ${item.displayName}`}
            onCheckedChange={enabled =>
              void enableAction.run(() => write({ _tag: 'set-enabled', instanceId: item.instanceId, enabled }))
            }
          />
        </span>
      </div>
    </li>
  )
}

/**
 * Settings > Workspace > Providers: the Harness Instances worth listing (configured, detected on this machine or
 * asked for), with their configuration, status and updates. Every other driver is offered by Add provider.
 */
export function HarnessesPane(): React.JSX.Element {
  const harnessSettings = useHarnessSettingsStore()
  const instances = useHarnessInstancesStore()
  const maintenance = useHarnessMaintenanceStore()
  const rows = useHarnessRowsStore()
  const antigravityRuntime = useHarnessInstallStore('antigravity')
  const [selected, setSelected] = useState<string | null>(null)
  // The instance a deep link asked for stays listed while it is the one in play, even when it is not set up.
  const [focusId, setFocusId] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  // The instance to bring into view once it is the one shown, and the one that was just removed.
  const [revealId, setRevealId] = useState<string | null>(null)
  const [removedId, setRemovedId] = useState<string | null>(null)
  const uninstallAgent = useAcpRegistryUninstallStore()
  const refreshAction = useAction({ id: 'harness-refresh', title: 'Could not refresh providers' })
  const checkAction = useAction({ id: 'harness-check', title: 'Could not check providers for updates' })
  const updateAllAction = useAction({ id: 'harness-update-all', title: 'Could not update every provider' })
  const now = useTick(30_000)
  const focus = useCallback((kind: HarnessKind) => {
    setSelected(kind)
    setFocusId(kind)
    setRevealId(null)
    setRemovedId(null)
  }, [])
  useProvidersFocus(focus)

  const view = remoteData(instances.settings)
  const settingsError = remoteError(instances.settings)?.message ?? null
  const write = useSerialSettingsWrites(view, harnessSettings.update)
  const maintenanceRows = remoteData(maintenance.rows)
  const runtimeInstalled = remoteData(antigravityRuntime.state)?.installedVersion != null
  const items = useMemo(
    () =>
      sortHarnessInstances(
        visibleHarnessInstances(mergeHarnessInstances({ settings: view, rows, maintenance: maintenanceRows }), {
          focusId,
          managedRuntimeDrivers: runtimeInstalled ? MANAGED_RUNTIME_DRIVERS : NO_DRIVERS,
        }),
      ),
    [view, rows, maintenanceRows, focusId, runtimeInstalled],
  )
  const shownIds = new Set<string>(items.map(item => item.instanceId))
  // Detection arrives after the settings: until it does, only configured instances can be listed, and the list says
  // it is still looking. The items re-filter as soon as the lifecycle rows arrive.
  const detecting = rows === null
  const loading = view === null || (detecting && items.length === 0)
  const selectedId = resolveSelectedInstanceId(selected, items)
  const selectedItem = items.find(item => item.instanceId === selectedId) ?? null
  // A new instance is in `selected` before the settings view contains it; until then the list shows the fallback. The
  // scroll waits for the instance to be the one shown, so it reveals its own detail and row.
  const revealing = revealId !== null && revealId === selectedId
  // Deleting an instance unmounts its detail, and the focused Delete button with it: focus moves to the row that
  // takes its place once the list no longer holds the deleted one.
  const removedGone = removedId !== null && !items.some(item => item.instanceId === removedId)
  const candidates = updateCandidates(items)
  const checkedAt = latestCheckedAt(maintenanceRows)

  const check = (instanceId: HarnessInstanceId): Promise<ActionOutcome> => maintenance.check({ instanceId })
  const update = (instanceId: HarnessInstanceId): Promise<ActionOutcome> => maintenance.update({ instanceId })
  // The same updates and the same outcome rules as "Update everything" in the sidebar.
  const updateAll = async (): Promise<ActionOutcome> => {
    // Only default instances of command-line drivers have version rows today, so every candidate is a kind.
    const kinds = candidates.map(item => item.instanceId).filter(isHarnessKind)
    const outcomes = await Promise.all(
      kinds.map(async kind => ({ kind, result: await maintenance.update({ instanceId: kind }) })),
    )
    const names = Object.fromEntries(items.map(item => [item.instanceId, item.displayName]))
    const { failures } = summarizeHarnessUpdates(outcomes, names)
    return failures.length === 0 ? { ok: true } : { ok: false, message: failures.join(' ') }
  }
  const select = (instanceId: HarnessInstanceId) => {
    setRevealId(instanceId)
    setRemovedId(null)
    setSelected(instanceId)
    setFocusId(current => (current === instanceId ? current : null))
  }

  // Removes an instance (or resets a default one). A registry agent that no other instance runs loses its managed
  // files too; main refuses while the agent is in use, which is not worth telling the user about.
  const remove = async (instanceId: HarnessInstanceId): Promise<ActionOutcome> => {
    const release: { agentId: string | null } = { agentId: null }
    // Resetting a default instance leaves it listed while it is the one in play, so its detail does not vanish under
    // the user; deleting an extra instance removes it for good. The pin goes up first so no render drops the row.
    if (items.some(item => item.instanceId === instanceId && item.isDefault)) setFocusId(instanceId)
    const result = await write(saved => {
      release.agentId = saved ? registryAgentToRelease(listHarnessInstances(saved.instances), instanceId) : null
      return { _tag: 'remove', instanceId }
    })
    if (!result.ok) return result
    setRemovedId(instanceId)
    setFocusId(current => (current === instanceId && !isDefaultInstanceId(instanceId) ? null : current))
    if (release.agentId !== null) void uninstallAgent({ agentId: release.agentId })
    return { ok: true }
  }

  const addButton = (
    <TextTooltip
      label="Add provider"
      trigger={
        <Button type="button" variant="ghost" size="icon-xs" aria-label="Add provider" onClick={() => setAddOpen(true)}>
          <Plus />
        </Button>
      }
    />
  )

  return (
    <div className="@container/providers flex min-h-0 flex-1 flex-col gap-4">
      <section aria-label="Providers" className="flex flex-1 flex-col gap-3 @min-[48rem]/providers:min-h-[26rem]">
        <div className="flex shrink-0 flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1">
              <h2 className="text-[13px] font-semibold tracking-tight">Providers</h2>
              {addButton}
            </div>
            <p className="text-muted-foreground mt-0.5 text-[11px]">
              Configure the coding agents Watchtower can drive: where they run, their environment and models, and
              updates.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={checkAction.pending}
              onClick={() => void checkAction.run(() => maintenance.check({}))}
            >
              {checkAction.pending ? 'Checking…' : 'Check for updates'}
            </Button>
            <TextTooltip
              label={updateAllTooltip(candidates)}
              trigger={
                <span>
                  {candidates.length === 0 ? (
                    <Button type="button" variant="outline" size="xs" disabled>
                      Update all
                    </Button>
                  ) : (
                    <ConfirmRemove
                      label="Update all"
                      tone="default"
                      prompt={`Update ${candidates.length} ${candidates.length === 1 ? 'provider' : 'providers'}?`}
                      onConfirm={() => void updateAllAction.run(updateAll)}
                    />
                  )}
                </span>
              }
            />
            <TextTooltip
              label="Re-detect every provider and re-check its status"
              trigger={
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label="Refresh"
                  disabled={refreshAction.pending}
                  onClick={() => void refreshAction.run(() => harnessSettings.refresh(undefined))}
                >
                  <RefreshCw className={cn(refreshAction.pending && 'animate-spin')} />
                  <span className="text-muted-foreground text-[11px]" aria-live="polite">
                    {formatLastChecked(checkedAt, now)}
                  </span>
                </Button>
              }
            />
          </div>
        </div>
        {view !== null && <RemoteNotice remote={instances.settings} />}
        {remoteErrorMessage(maintenance.rows) && (
          <p role="status" className="text-muted-foreground text-[11px]">
            Version checks are unavailable right now.
          </p>
        )}

        {loading ? (
          <div className="border-border flex min-h-64 rounded-lg border @min-[48rem]/providers:flex-1">
            {view === null && settingsError ? (
              <Empty role="alert">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <ServerCrash />
                  </EmptyMedia>
                  <EmptyTitle>Providers could not be loaded</EmptyTitle>
                  <EmptyDescription>{settingsError}</EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button type="button" variant="outline" size="xs" onClick={harnessSettings.reload}>
                    <RefreshCw /> Retry
                  </Button>
                </EmptyContent>
              </Empty>
            ) : (
              <Empty role="status" aria-live="polite">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <LoaderCircle className="animate-spin" />
                  </EmptyMedia>
                  <EmptyTitle>Loading providers…</EmptyTitle>
                </EmptyHeader>
              </Empty>
            )}
          </div>
        ) : items.length === 0 ? (
          <div className="border-border flex min-h-64 rounded-lg border @min-[48rem]/providers:flex-1">
            <Empty>
              <EmptyHeader>
                <EmptyTitle>No providers found</EmptyTitle>
                <EmptyDescription>
                  Watchtower did not detect a coding agent on this machine. Add a provider to set one up.
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button type="button" size="xs" onClick={() => setAddOpen(true)}>
                  <Plus /> Add provider
                </Button>
              </EmptyContent>
            </Empty>
          </div>
        ) : (
          <div
            ref={revealing ? revealSelection : undefined}
            // From a 48rem container the group fills the pane's height as a master/detail whose list and detail scroll
            // on their own; below it the list stacks above the detail and the dialog body is the only scroll.
            className="border-border overflow-hidden rounded-lg border @min-[48rem]/providers:grid @min-[48rem]/providers:min-h-0 @min-[48rem]/providers:flex-1 @min-[48rem]/providers:grid-cols-[17rem_minmax(0,1fr)] @min-[48rem]/providers:grid-rows-[minmax(0,1fr)]"
          >
            <div className="border-border/60 bg-muted/10 border-b @min-[48rem]/providers:flex @min-[48rem]/providers:min-h-0 @min-[48rem]/providers:flex-col @min-[48rem]/providers:border-r @min-[48rem]/providers:border-b-0">
              <ScrollArea className="max-h-72 @min-[48rem]/providers:max-h-none @min-[48rem]/providers:min-h-0 @min-[48rem]/providers:flex-1">
                <nav ref={removedGone ? focusSelectedRow : undefined} aria-label="Providers">
                  <ul className="divide-border/50 divide-y">
                    {items.map(item => (
                      <ProviderListRow
                        key={item.instanceId}
                        item={item}
                        selected={item.instanceId === selectedId}
                        write={write}
                        onSelect={() => select(item.instanceId)}
                        onUpdate={update}
                      />
                    ))}
                  </ul>
                  {detecting && (
                    <p
                      role="status"
                      aria-live="polite"
                      className="text-muted-foreground border-border/50 flex items-center gap-3 border-t px-3 py-3 text-[12px]"
                    >
                      <LoaderCircle className="size-4 shrink-0 animate-spin" />
                      Detecting providers on this machine…
                    </p>
                  )}
                </nav>
                <button
                  type="button"
                  className="text-muted-foreground hover:bg-muted/25 hover:text-foreground focus-visible:bg-muted/25 focus-visible:text-foreground border-border/50 flex w-full cursor-pointer items-center gap-3 border-t px-3 py-3 text-left text-[12.5px] transition-colors outline-none"
                  onClick={() => setAddOpen(true)}
                >
                  <Plus className="size-4 shrink-0" />
                  Add provider
                </button>
              </ScrollArea>
            </div>
            <div data-provider-detail className="min-w-0 @min-[48rem]/providers:min-h-0">
              {selectedItem ? (
                <ScrollArea className="@min-[48rem]/providers:h-full">
                  <div className="p-4">
                    <HarnessDetail
                      key={selectedItem.instanceId}
                      item={selectedItem}
                      encryptionAvailable={view?.encryptionAvailable ?? false}
                      write={write}
                      onRemove={remove}
                      onCheck={check}
                      onUpdate={update}
                    />
                  </div>
                </ScrollArea>
              ) : null}
            </div>
          </div>
        )}
      </section>

      <AddHarnessDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        onCreated={id => select(id)}
        shownInstanceIds={shownIds}
      />
    </div>
  )
}
