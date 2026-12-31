import { componentMark, type DesignComponent, type DesignLibrary } from '@watchtower/shared/schemas/design-library'
import { Component, Ellipsis } from 'lucide-react'
import { useRef, useState } from 'react'

import { Badge } from '@/renderer/components/ui/badge'
import { Button } from '@/renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/renderer/components/ui/dropdown-menu'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/renderer/components/ui/empty'
import { Input } from '@/renderer/components/ui/input'

import { DeleteDialog } from '../DeleteDialog'
import { RenameDialog } from '../RenameDialog'
import { ComponentPreview } from './ComponentPreview'
import { useLibraryWrite } from './use-library'

const usesLabel = ({ useCount }: DesignComponent): string =>
  useCount === 0 ? 'Not used yet' : `${useCount} ${useCount === 1 ? 'use' : 'uses'}`

export function ComponentGrid({ library }: { readonly library: DesignLibrary }) {
  const [search, setSearch] = useState('')
  const grid = useRef<HTMLElement>(null)
  if (library.components.length === 0)
    return (
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Component />
          </EmptyMedia>
          <EmptyTitle>No components yet</EmptyTitle>
          <EmptyDescription>
            Open a design, right-click a layer such as a button or a card, and choose Make component.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  const wanted = search.trim().toLocaleLowerCase()
  const shown = library.components.filter(({ name }) => name.toLocaleLowerCase().includes(wanted))
  return (
    <section
      ref={grid}
      tabIndex={-1}
      aria-label="Components"
      className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-6 py-6 outline-none"
    >
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-sm font-medium">
          Components <span className="text-muted-foreground font-normal tabular-nums">{library.components.length}</span>
        </h2>
        <Input
          size="sm"
          aria-label="Search components"
          placeholder="Search components"
          className="max-w-56"
          value={search}
          onChange={event => setSearch(event.currentTarget.value)}
        />
      </div>
      {shown.length === 0 ? (
        <p className="text-muted-foreground py-12 text-center text-sm">No components match.</p>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-4">
          {shown.map(component => (
            <ComponentCard
              key={component.id}
              library={library}
              component={component}
              onDeleted={() => grid.current?.focus()}
            />
          ))}
        </ul>
      )}
    </section>
  )
}

function ComponentCard({
  library: { projectId },
  component,
  onDeleted,
}: {
  readonly library: DesignLibrary
  readonly component: DesignComponent
  readonly onDeleted: () => void
}) {
  const write = useLibraryWrite(projectId)
  const [dialog, setDialog] = useState<'rename' | 'delete' | null>(null)
  const { id, name, revision } = component
  return (
    <li className="overflow-hidden rounded-xl border [contain-intrinsic-size:240px_210px] [content-visibility:auto]">
      <ComponentPreview projectId={projectId} mark={componentMark({ componentId: id, revision })} height={150} />
      <div className="flex items-center gap-2 border-t p-3 pr-2">
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[13px] font-medium">{name}</h3>
          <p className="text-muted-foreground truncate text-xs">{usesLabel(component)}</p>
        </div>
        {component.outdatedCount > 0 && <Badge variant="outline">{component.outdatedCount} to update</Badge>}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button type="button" variant="ghost" size="icon-xs" aria-label={`Actions for ${name}`} />}
          >
            <Ellipsis />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => setDialog('rename')}>Rename</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={() => setDialog('delete')}>
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {dialog === 'rename' && (
        <RenameDialog
          title="Rename component"
          name={name}
          onRename={next =>
            void write("Couldn't rename the component", { _tag: 'renameComponent', componentId: id, name: next })
          }
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'delete' && (
        <DeleteDialog
          title={`Delete ${name}?`}
          description="Screens that use it keep their layers as they are. This can't be undone."
          onDelete={() =>
            void write("Couldn't delete the component", { _tag: 'removeComponent', componentId: id }).then(onDeleted)
          }
          onClose={() => setDialog(null)}
        />
      )}
    </li>
  )
}
