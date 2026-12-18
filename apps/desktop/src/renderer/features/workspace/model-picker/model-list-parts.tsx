import { Star } from 'lucide-react'
import type { KeyboardEvent, Ref } from 'react'

import { Input } from '@/renderer/components/ui/input'
import { cn } from '@/renderer/platform/lib/utils'

/** The combobox that filters a model list. Its list is the listbox named by `listId`. */
export function ModelSearchField({
  inputRef,
  listId,
  activeOptionId,
  placeholder = 'Search models…',
  query,
  onQueryChange,
  onKeyDown,
}: {
  readonly inputRef: Ref<HTMLInputElement>
  readonly listId: string
  readonly activeOptionId: string | undefined
  readonly placeholder?: string
  readonly query: string
  readonly onQueryChange: (query: string) => void
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void
}) {
  return (
    <div className="px-2 pt-2">
      <div className="border-border/70 focus-within:border-ring border-b pb-2.5 transition-colors">
        <Input
          ref={inputRef}
          role="combobox"
          aria-label="Search models"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={activeOptionId}
          placeholder={placeholder}
          value={query}
          onChange={event => onQueryChange(event.target.value)}
          onKeyDown={onKeyDown}
          autoFocus
          className="h-7 rounded-none border-0 bg-transparent px-0 text-[13px] shadow-none focus-visible:ring-0 dark:bg-transparent"
        />
      </div>
    </div>
  )
}

/** The star on a model row. Place it inside a `group/row` wrapper that also holds the row's option button. */
export function FavoriteStarButton({
  label,
  favorite,
  highlighted,
  disabled,
  onClick,
}: {
  readonly label: string
  readonly favorite: boolean
  readonly highlighted: boolean
  readonly disabled: boolean
  readonly onClick: () => void
}) {
  return (
    <button
      type="button"
      // Focus stays in the search box while arrows move the highlight. Tab from there reaches only the highlighted
      // row's star, so the list is not one tab stop per model.
      tabIndex={highlighted ? 0 : -1}
      disabled={disabled}
      aria-label={`Favorite ${label}`}
      aria-pressed={favorite}
      onClick={onClick}
      className={cn(
        'text-muted-foreground hover:text-foreground absolute top-1/2 right-7 grid size-6 -translate-y-1/2 cursor-pointer place-items-center rounded-md transition-opacity disabled:cursor-default disabled:opacity-50',
        favorite || highlighted ? 'opacity-100' : 'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100',
      )}
    >
      <Star aria-hidden className={cn('size-3.5', favorite && 'fill-amber-400 text-amber-400')} />
    </button>
  )
}
