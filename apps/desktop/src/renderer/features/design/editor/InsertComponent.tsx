import { componentMark } from '@watchtower/shared/schemas/design-library'
import { Component } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { Input } from '@/renderer/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/renderer/components/ui/popover'

import { ComponentPreview } from '../library/ComponentPreview'
import type { CanvasPlace } from './canvas-commands'
import { useComponentCommands, useDesignLibrary } from './use-components'

/** Puts a component after the selected layer, or on top of the selected screen. */
export function InsertComponent({
  place,
  disabled,
  onInserted,
}: {
  readonly place: CanvasPlace
  readonly disabled: boolean
  readonly onInserted: () => void
}) {
  const library = useDesignLibrary(place)
  const { insert } = useComponentCommands(place)
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const wanted = search.trim().toLocaleLowerCase()
  const shown = library?.components.filter(({ name }) => name.toLocaleLowerCase().includes(wanted)) ?? []
  return (
    <Popover
      open={open}
      onOpenChange={next => {
        setOpen(next)
        if (!next) setSearch('')
      }}
    >
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Insert a component"
            title="Insert a component"
          >
            <Component />
          </Button>
        }
      />
      <PopoverContent side="top" sideOffset={10} className="w-80">
        {library?.components.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            No components yet. Right-click a layer and choose Make component.
          </p>
        ) : (
          <>
            <Input
              size="sm"
              aria-label="Search components"
              placeholder="Search components"
              value={search}
              onChange={event => setSearch(event.currentTarget.value)}
            />
            {disabled && <p className="text-muted-foreground text-xs">Select a screen first.</p>}
            <ul className="-m-1 grid max-h-80 grid-cols-2 gap-2 overflow-y-auto p-1">
              {shown.map(({ id, name, revision }) => (
                <li key={id}>
                  <button
                    type="button"
                    disabled={disabled}
                    className="hover:border-foreground/25 focus-visible:ring-ring w-full overflow-hidden rounded-lg border text-left outline-none focus-visible:ring-2 disabled:opacity-60"
                    onClick={() => {
                      setOpen(false)
                      void insert(id)
                      onInserted()
                    }}
                  >
                    {library && (
                      <ComponentPreview
                        projectId={library.projectId}
                        mark={componentMark({ componentId: id, revision })}
                        width={142}
                        height={84}
                      />
                    )}
                    <span className="block truncate px-2 py-1.5 text-xs">{name}</span>
                  </button>
                </li>
              ))}
            </ul>
            {shown.length === 0 && <p className="text-muted-foreground text-xs">No components match.</p>}
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}
