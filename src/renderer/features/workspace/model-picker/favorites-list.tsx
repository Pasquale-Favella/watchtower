import { Check } from 'lucide-react'
import { type KeyboardEvent, type Ref, useId } from 'react'

import { LoadingRegion } from '@/renderer/components/blocks/skeletons'
import { Skeleton } from '@/renderer/components/ui/skeleton'
import { HarnessIcon } from '@/renderer/features/harnesses/public.js'
import { cn } from '@/renderer/platform/lib/utils'

import { type FavoriteModel, searchFavoriteModels } from './favorites.js'
import { FavoriteStarButton, ModelSearchField } from './model-list-parts.js'

/**
 * The Favorites view: the starred models of every agent in one searchable list. Each row names its model and carries
 * its agent's icon. Picking a row chooses that agent and model together. Keyboard: arrows move, Enter picks, Escape
 * closes, like the model list of one agent.
 */
export function FavoritesList({
  inputRef,
  entries,
  pending,
  query,
  onQueryChange,
  checkedKey,
  highlightedKey,
  onHighlight,
  onPick,
  onToggleFavorite,
  favoritePending,
  onClose,
  onLeaveSearch,
}: {
  readonly inputRef: Ref<HTMLInputElement>
  readonly entries: readonly FavoriteModel[]
  /** An agent with favourites is still being read. */
  readonly pending: boolean
  readonly query: string
  readonly onQueryChange: (query: string) => void
  /** The row of the agent and model the Conversation uses now, when it is a favourite. */
  readonly checkedKey: string | null
  readonly highlightedKey: string | null
  readonly onHighlight: (key: string) => void
  readonly onPick: (key: string) => void
  readonly onToggleFavorite: (instanceId: string, modelId: string) => void
  /** A favourites write is in flight: the stars wait, so quick clicks cannot overwrite each other. */
  readonly favoritePending: boolean
  readonly onClose: () => void
  /** ArrowLeft on an empty search moves focus to the rail. */
  readonly onLeaveSearch: () => void
}) {
  const listId = useId()
  const rows = searchFavoriteModels(entries, query)
  const blankQuery = query.trim() === ''
  const highlightedRow = rows.findIndex(row => row.key === (highlightedKey ?? checkedKey))
  const highlightIndex = highlightedRow < 0 ? 0 : highlightedRow
  const activeRow = rows[highlightIndex]
  const optionId = (index: number) => `${listId}-option-${index}`

  function move(delta: number) {
    if (rows.length === 0) return
    const next = rows[(highlightIndex + delta + rows.length) % rows.length]
    if (next) onHighlight(next.key)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      move(event.key === 'ArrowDown' ? 1 : -1)
    } else if (event.key === 'Enter' && activeRow) {
      event.preventDefault()
      onPick(activeRow.key)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
    } else if (event.key === 'ArrowLeft' && blankQuery) {
      event.preventDefault()
      onLeaveSearch()
    }
    event.stopPropagation()
  }

  return (
    <div className="bg-muted/40 flex min-h-0 min-w-0 flex-1 flex-col">
      <ModelSearchField
        inputRef={inputRef}
        listId={listId}
        activeOptionId={activeRow ? optionId(highlightIndex) : undefined}
        placeholder="Search favorites…"
        query={query}
        onQueryChange={onQueryChange}
        onKeyDown={handleKeyDown}
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {pending && entries.length === 0 ? (
          <LoadingRegion label="Loading models…" className="flex flex-col gap-1 p-2">
            {Array.from({ length: 3 }, (_, row) => (
              <div key={row} className="flex items-center gap-2 px-2 py-1.5">
                <Skeleton className="size-4 shrink-0 rounded-sm" />
                <Skeleton className="h-3 w-2/5" />
              </div>
            ))}
          </LoadingRegion>
        ) : (
          <>
            <div id={listId} role="listbox" aria-label="Favorite models">
              {rows.map((row, index) => {
                const checked = row.key === checkedKey
                return (
                  <div key={row.key} role="presentation" className="group/row relative">
                    <button
                      id={optionId(index)}
                      type="button"
                      role="option"
                      aria-selected={checked}
                      aria-label={row.model.label}
                      aria-description={row.identity.label}
                      onMouseEnter={() => onHighlight(row.key)}
                      onClick={() => onPick(row.key)}
                      className={cn(
                        'hover:bg-accent focus-visible:bg-accent relative flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 pr-14 text-left transition-colors outline-none',
                        index === highlightIndex && 'bg-accent',
                        checked && 'bg-accent/60',
                      )}
                    >
                      <span
                        className="text-muted-foreground inline-flex shrink-0"
                        {...(row.identity.accentColor ? { style: { color: row.identity.accentColor } } : {})}
                      >
                        <HarnessIcon kind={row.connection.harnessKind} className="size-4" />
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-[12px] font-medium">{row.model.label}</span>
                          {row.model.isCustom && (
                            <span className="bg-muted text-muted-foreground shrink-0 rounded px-1 text-[9px] leading-4">
                              Custom
                            </span>
                          )}
                        </span>
                        <span className="text-muted-foreground truncate text-[9.5px]">{row.identity.label}</span>
                      </span>
                      {checked && <Check className="text-primary size-4 shrink-0" aria-hidden />}
                    </button>
                    <FavoriteStarButton
                      label={row.model.label}
                      favorite
                      highlighted={index === highlightIndex}
                      disabled={favoritePending}
                      onClick={() => onToggleFavorite(row.instanceId, row.model.id)}
                    />
                  </div>
                )
              })}
            </div>
            {rows.length === 0 && (
              <p className="text-muted-foreground px-2 py-6 text-center text-[12px]">
                {blankQuery ? 'Star models to see them here.' : 'No matching models'}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  )
}
