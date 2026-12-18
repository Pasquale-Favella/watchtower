import type { HarnessCustomModel } from '@watchtower/shared/schemas/harness-settings'
import { ArrowDown, ArrowUp, Pencil, Plus, Star, X } from 'lucide-react'
import { useMemo, useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { Switch } from '@/renderer/components/ui/switch'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { type HarnessModelPreferences } from '@/renderer/features/harnesses/public'
import { cn } from '@/renderer/platform/lib/utils'

import {
  buildModelList,
  checkCustomModel,
  type DiscoveredModel,
  filterModelRows,
  type HarnessModelRow,
  MODEL_FILTER_THRESHOLD,
  modelCounts,
  modelCountsLabel,
  moveModel,
  nextHiddenForBulk,
  removeCustomModel,
  toggleSlug,
  upsertCustomModel,
} from './harness-model-list'
import { type ActionOutcome, useAction } from './harness-pane-hooks'
import { InlineError } from './harness-pane-parts'
import { SettingsSection } from './settings-row'
import type { HarnessDiscoveredModels } from './use-settings-store'

/** What the section says for each discovery state; `custom` is the sentence about custom models, if they apply. */
function stateMessage(state: HarnessDiscoveredModels['state'], custom: string): string | null {
  switch (state) {
    case 'loading':
      return 'Loading models…'
    case 'listed':
      return null
    case 'session':
      return `This Harness only lists models while a session is open.${custom}`
    case 'unavailable':
      return `Models are not available right now.${custom}`
  }
}

/** Whether the Harness can list models at all: a disabled or missing one has no connection, which is not an error. */
export type ModelsAvailability = 'available' | 'disabled' | 'not-installed'

interface Props {
  readonly kind: string
  readonly harnessName: string
  readonly availability: ModelsAvailability
  readonly discovered: HarnessDiscoveredModels
  readonly preferences: HarnessModelPreferences
  readonly onSavePreferences: (next: {
    readonly hidden: readonly string[]
    readonly favorites: readonly string[]
    readonly order: readonly string[]
  }) => Promise<ActionOutcome>
  readonly onSaveCustomModels: (next: readonly HarnessCustomModel[]) => Promise<ActionOutcome>
  /** False for a driver that takes no custom model slugs (Antigravity): the Add model control and its note go away. */
  readonly allowCustomModels?: boolean
}

/** Models the picker offers for this Harness: live discovery plus the user's favourites, order, hidden and custom ones. */
export function HarnessModelsSection({
  kind,
  harnessName,
  availability,
  discovered,
  preferences,
  onSavePreferences,
  onSaveCustomModels,
  allowCustomModels = true,
}: Props) {
  const action = useAction()
  const [filter, setFilter] = useState('')
  const [editor, setEditor] = useState<{ readonly editing: string | null } | null>(null)

  const discoveredModels: readonly DiscoveredModel[] = discovered.models
  const list = useMemo(
    () => buildModelList({ discovered: discoveredModels, preferences }),
    [discoveredModels, preferences],
  )
  const counts = modelCounts(list)
  const showFilter = list.rows.length > MODEL_FILTER_THRESHOLD
  const isFiltering = showFilter && filter.trim() !== ''
  const rows = isFiltering ? filterModelRows(list.rows, filter) : list.rows
  const busy = action.pending

  const savePreferences = (
    change: Partial<{ hidden: readonly string[]; favorites: readonly string[]; order: readonly string[] }>,
  ) =>
    void action.run(() =>
      onSavePreferences({
        hidden: preferences.hidden,
        favorites: preferences.favorites,
        order: preferences.order,
        ...change,
      }),
    )
  const builtInCount = list.rows.filter(row => !row.isCustom && !row.unreported).length
  const allHidden =
    builtInCount > 0 && list.rows.filter(row => !row.isCustom && !row.unreported).every(row => row.hidden)
  const takenSlugs = new Set(list.rows.map(row => row.slug))
  const customNote = allowCustomModels ? ' Custom models still work.' : ''
  const message =
    availability === 'disabled'
      ? `${harnessName} is disabled, so its models are not listed.${customNote}`
      : availability === 'not-installed'
        ? `${harnessName} is not installed, so its models are not listed.${customNote}`
        : (stateMessage(discovered.state, customNote) ?? `Models ${harnessName} offers in the model picker.`)

  return (
    <SettingsSection
      title="Models"
      action={
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busy || builtInCount === 0 || counts.hidden === 0}
            onClick={() => savePreferences({ hidden: nextHiddenForBulk(list, preferences.hidden, false) })}
          >
            Enable all
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busy || builtInCount === 0 || allHidden}
            onClick={() => savePreferences({ hidden: nextHiddenForBulk(list, preferences.hidden, true) })}
          >
            Disable all
          </Button>
          {allowCustomModels && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() => setEditor({ editing: null })}
            >
              <Plus /> Add model
            </Button>
          )}
        </div>
      }
    >
      <div className="text-muted-foreground flex items-center justify-between gap-2 px-3 py-2 text-[11px]">
        <span>
          {message}
          {availability === 'available' && discovered.state === 'unavailable' && (
            <>
              {' '}
              <button type="button" className="text-foreground underline underline-offset-2" onClick={discovered.retry}>
                Retry
              </button>
            </>
          )}
        </span>
        {list.rows.length > 0 && <span className="shrink-0">{modelCountsLabel(counts)}</span>}
      </div>
      {showFilter && (
        <div className="px-3 py-2">
          <Input
            aria-label={`Filter ${harnessName} models`}
            placeholder="Filter models"
            value={filter}
            size="sm"
            onChange={event => setFilter(event.target.value)}
          />
        </div>
      )}
      {editor && allowCustomModels && (
        <CustomModelForm
          key={editor.editing ?? 'new'}
          kind={kind}
          editing={editor.editing}
          initial={preferences.customModels.find(model => model.slug === editor.editing) ?? null}
          taken={takenSlugs}
          onCancel={() => setEditor(null)}
          onSubmit={async model => {
            const next = upsertCustomModel(preferences.customModels, model, editor.editing)
            const ok = await action.run(() => onSaveCustomModels(next))
            if (ok) setEditor(null)
            return ok
          }}
        />
      )}
      {rows.length === 0 && list.rows.length > 0 && (
        <p className="text-muted-foreground px-3 py-2.5 text-[11px]">No models match the filter.</p>
      )}
      <ul className="flex flex-col py-1">
        {rows.map(row => (
          <ModelRow
            key={row.slug}
            row={row}
            busy={busy}
            isFiltering={isFiltering}
            onToggleFavorite={() =>
              savePreferences({ favorites: toggleSlug(preferences.favorites, row.slug, !row.favorite) })
            }
            onMove={direction => savePreferences({ order: moveModel(list, row.slug, direction) })}
            onSetHidden={hidden => savePreferences({ hidden: toggleSlug(preferences.hidden, row.slug, hidden) })}
            onEdit={() => setEditor({ editing: row.slug })}
            onRemove={() =>
              void action.run(() => onSaveCustomModels(removeCustomModel(preferences.customModels, row.slug)))
            }
          />
        ))}
      </ul>
      <InlineError message={action.error} />
    </SettingsSection>
  )
}

function ModelRow({
  row,
  busy,
  isFiltering,
  onToggleFavorite,
  onMove,
  onSetHidden,
  onEdit,
  onRemove,
}: {
  readonly row: HarnessModelRow
  readonly busy: boolean
  readonly isFiltering: boolean
  readonly onToggleFavorite: () => void
  readonly onMove: (direction: -1 | 1) => void
  readonly onSetHidden: (hidden: boolean) => void
  readonly onEdit: () => void
  readonly onRemove: () => void
}) {
  const hidden = row.hidden
  return (
    <li
      data-model-slug={row.slug}
      className={cn('hover:bg-muted/30 flex h-8 items-center gap-2 px-3', hidden && 'opacity-60')}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        disabled={busy}
        aria-pressed={row.favorite}
        aria-label={`Favorite ${row.name}`}
        onClick={onToggleFavorite}
      >
        <Star className={cn(row.favorite && 'text-warning fill-current')} />
      </Button>
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className={cn('truncate text-xs', hidden ? 'text-muted-foreground' : 'text-foreground')}>{row.name}</span>
        {row.name !== row.slug && (
          <code className="text-muted-foreground/70 truncate font-mono text-[10.5px]">{row.slug}</code>
        )}
        {row.isCustom && <span className="text-muted-foreground/70 shrink-0 text-[10.5px]">custom</span>}
        {row.unreported && <span className="text-muted-foreground/70 shrink-0 text-[10.5px]">not reported</span>}
      </span>
      {!hidden && !isFiltering && (
        <span className="flex shrink-0 items-center">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={busy || !row.canMoveUp}
            aria-label={`Move ${row.name} up`}
            onClick={() => onMove(-1)}
          >
            <ArrowUp />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={busy || !row.canMoveDown}
            aria-label={`Move ${row.name} down`}
            onClick={() => onMove(1)}
          >
            <ArrowDown />
          </Button>
        </span>
      )}
      {row.isCustom && (
        <span className="flex shrink-0 items-center">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={busy}
            aria-label={`Edit ${row.slug}`}
            onClick={onEdit}
          >
            <Pencil />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={busy}
            aria-label={`Remove ${row.slug}`}
            onClick={onRemove}
          >
            <X />
          </Button>
        </span>
      )}
      <TextTooltip
        label={
          row.isCustom
            ? 'Custom models are always shown in the picker'
            : hidden
              ? 'Hidden from picker'
              : 'Shown in picker'
        }
        trigger={
          <span className="flex shrink-0 items-center">
            <Switch
              size="sm"
              checked={!hidden}
              disabled={busy || row.isCustom || row.unreported}
              aria-label={`Show ${row.name} in the model picker`}
              onCheckedChange={checked => onSetHidden(!checked)}
            />
          </span>
        }
      />
    </li>
  )
}

function CustomModelForm({
  kind,
  editing,
  initial,
  taken,
  onCancel,
  onSubmit,
}: {
  readonly kind: string
  readonly editing: string | null
  readonly initial: HarnessCustomModel | null
  readonly taken: ReadonlySet<string>
  readonly onCancel: () => void
  readonly onSubmit: (model: HarnessCustomModel) => Promise<boolean>
}) {
  const [slug, setSlug] = useState(initial?.slug ?? '')
  const [name, setName] = useState(initial?.name ?? '')
  const [issue, setIssue] = useState<string | null>(null)
  const submit = async () => {
    const check = checkCustomModel({ slug, name }, taken, editing)
    if (!check.ok) {
      setIssue(check.message)
      return
    }
    setIssue(null)
    await onSubmit(check.model)
  }
  const idPrefix = `harness-${kind}-custom-model`
  return (
    <form
      className="flex flex-col gap-2 px-3 py-2.5"
      aria-label={editing ? `Edit custom model ${editing}` : 'Add custom model'}
      onSubmit={event => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className="flex items-center gap-2">
        <label htmlFor={`${idPrefix}-slug`} className="sr-only">
          Model slug
        </label>
        <Input
          id={`${idPrefix}-slug`}
          autoFocus
          value={slug}
          placeholder="Model slug"
          spellCheck={false}
          aria-invalid={issue ? true : undefined}
          size="sm"
          className="flex-1 font-mono"
          onChange={event => setSlug(event.target.value)}
        />
        <label htmlFor={`${idPrefix}-name`} className="sr-only">
          Display name (optional)
        </label>
        <Input
          id={`${idPrefix}-name`}
          value={name}
          placeholder="Display name (optional)"
          size="sm"
          className="flex-1"
          onChange={event => setName(event.target.value)}
        />
      </div>
      <div className="flex items-center gap-2">
        <Button type="submit" size="xs">
          {editing ? 'Save' : 'Add'}
        </Button>
        <Button type="button" variant="ghost" size="xs" onClick={onCancel}>
          Cancel
        </Button>
        {issue && (
          <span role="alert" className="text-destructive text-[11px]">
            {issue}
          </span>
        )}
      </div>
    </form>
  )
}
