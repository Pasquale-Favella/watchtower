import { ArrowLeft, ChevronRight } from 'lucide-react'
import { type ReactElement, useState } from 'react'

import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@/renderer/components/ui/command'
import { Kbd } from '@/renderer/components/ui/kbd'
import { usePaletteHotkey } from '@/renderer/features/shell/use-palette-hotkey'
import { usePaletteContributions } from '@/renderer/platform/hooks/use-palette-commands'
import { usePaletteStore } from '@/renderer/platform/hooks/use-palette-store'
import {
  findPalettePage,
  groupsLedBy,
  highlightedCommandId,
  isPalettePage,
  leadingActionId,
  orderedPaletteGroups,
  PALETTE_ACTIONS_PREFIX,
  type PaletteCommand,
  type PaletteGroup,
  visiblePaletteGroups,
} from '@/renderer/platform/lib/palette'

/** One per window. Its rows come from the mounted `usePaletteCommands` callers. */
export function CommandPalette(): ReactElement {
  usePaletteHotkey()
  const { open, setOpen, resetSearch } = usePaletteStore()
  const [wasOpen, setWasOpen] = useState(open)
  const [opening, setOpening] = useState(0)

  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setOpening(opening + 1)
  }

  function onOpenChange(nextOpen: boolean): void {
    setOpen(nextOpen)
    if (!nextOpen) resetSearch(undefined)
  }

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} className="top-[18%] sm:max-w-xl">
      <PaletteContent key={opening} onClose={() => onOpenChange(false)} />
    </CommandDialog>
  )
}

/** Keyed by opening: a palette reopened during its exit animation is still mounted, and must start on the first list. */
function PaletteContent({ onClose }: { readonly onClose: () => void }): ReactElement {
  const { searchText, setSearchText } = usePaletteStore()
  const contributions = usePaletteContributions()
  const [pageId, setPageId] = useState<string | null>(null)
  const [pageChanged, setPageChanged] = useState(false)
  const [pageQuery, setPageQuery] = useState('')
  const [lead, setLead] = useState<{ readonly query: string; readonly id: string } | null>(null)
  const [picked, setPicked] = useState<{ readonly query: string; readonly id: string } | null>(null)

  const rootGroups = orderedPaletteGroups(contributions.values())
  const page = findPalettePage(rootGroups, pageId)
  const query = page ? pageQuery : searchText
  const leadId = !page && lead?.query === query ? lead.id : null
  const groups = groupsLedBy(visiblePaletteGroups(page ? page.groups : rootGroups, query), leadId)
  const nextLeadId = page ? null : leadingActionId(groups, query)
  if (nextLeadId !== null && nextLeadId !== leadId) setLead({ query, id: nextLeadId })
  const highlighted = highlightedCommandId(groups, picked?.query === query ? picked.id : null)

  function showPage(id: string | null): void {
    setPageId(id)
    setPageQuery('')
    setPageChanged(true)
  }

  function select(command: PaletteCommand): void {
    if (isPalettePage(command)) {
      showPage(command.id)
      return
    }
    onClose()
    command.run()
  }

  return (
    <Command
      key={page?.id ?? 'root'}
      shouldFilter={false}
      loop
      vimBindings={false}
      className="p-0"
      value={highlighted}
      onValueChange={id => setPicked(id === highlightedCommandId(groups, null) ? null : { query, id })}
    >
      <CommandInput
        // The dialog focuses the first list itself; doing it here too would make it return focus to this input on close.
        autoFocus={pageChanged}
        aria-label={page?.label ?? 'Search commands'}
        value={query}
        onValueChange={page ? setPageQuery : setSearchText}
        onKeyDown={event => {
          if (!page || event.key !== 'Backspace' || event.repeat || pageQuery !== '') return
          event.preventDefault()
          showPage(null)
        }}
        placeholder={page?.placeholder ?? 'Search or run a command…'}
        leading={
          page && (
            <button
              type="button"
              aria-label="Back"
              onClick={() => showPage(null)}
              onKeyDown={event => {
                // Otherwise the list also takes Enter and runs its highlighted command.
                if (event.key === 'Enter') event.stopPropagation()
              }}
              className="text-muted-foreground hover:text-foreground focus-visible:outline-ring flex shrink-0 cursor-pointer items-center rounded-sm focus-visible:outline-2"
            >
              <ArrowLeft className="size-4" />
            </button>
          )
        }
      />
      <CommandList className="max-h-[min(26rem,60vh)] p-1">
        <CommandEmpty>Nothing matches your search.</CommandEmpty>
        {groups.map(group => (
          <PaletteGroupRows key={group.id} group={group} onSelect={select} />
        ))}
      </CommandList>
      <PaletteFooter page={page !== null} />
    </Command>
  )
}

function PaletteGroupRows({
  group,
  onSelect,
}: {
  readonly group: PaletteGroup
  readonly onSelect: (command: PaletteCommand) => void
}): ReactElement {
  return (
    <CommandGroup heading={group.heading}>
      {group.commands.map(command => (
        <CommandItem
          key={command.id}
          value={command.id}
          disabled={command.disabled ?? false}
          onSelect={() => onSelect(command)}
        >
          {command.icon}
          <span className="min-w-0 truncate">{command.label}</span>
          {command.detail && (
            <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">{command.detail}</span>
          )}
          {command.current && <span className="text-muted-foreground ml-auto text-xs">Current</span>}
          {isPalettePage(command) ? (
            <CommandShortcut>
              <ChevronRight />
            </CommandShortcut>
          ) : (
            <CommandShortcut className={command.current ? 'ml-0' : ''}>{command.shortcut}</CommandShortcut>
          )}
        </CommandItem>
      ))}
      {group.status !== undefined && (
        <CommandItem value={`${group.id}:status`} disabled>
          {group.status}
          <CommandShortcut />
        </CommandItem>
      )}
    </CommandGroup>
  )
}

function PaletteFooter({ page }: { readonly page: boolean }): ReactElement {
  return (
    <div className="bg-muted/50 text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 border-t px-3 py-2 text-xs">
      <PaletteHint keys={['↑', '↓']} label="Navigate" />
      <PaletteHint keys={['Enter']} label="Select" />
      {page ? (
        <PaletteHint keys={['Backspace']} label="Back" />
      ) : (
        <PaletteHint keys={[PALETTE_ACTIONS_PREFIX]} label="Actions only" />
      )}
      <PaletteHint keys={['Esc']} label="Close" />
    </div>
  )
}

function PaletteHint({ keys, label }: { readonly keys: readonly string[]; readonly label: string }): ReactElement {
  return (
    <span className="flex items-center gap-1">
      {keys.map(key => (
        <Kbd key={key}>{key}</Kbd>
      ))}
      {label}
    </span>
  )
}
