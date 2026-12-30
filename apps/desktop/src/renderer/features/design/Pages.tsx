import {
  type DesignOperation,
  type DesignPage,
  type DesignPageId,
  designPageIdSchema,
} from '@watchtower/shared/schemas/design'
import { ChevronDown, Layers as LayersIcon, MoreHorizontal, Plus } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/renderer/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/renderer/components/ui/popover'
import { cn } from '@/renderer/platform/lib/utils'

import { DeleteDialog } from './DeleteDialog'
import { nextName } from './new-screen'
import { RenameDialog } from './RenameDialog'

type PageDialog = { readonly kind: 'rename' | 'delete'; readonly page: DesignPage }

/** A list beside the canvas, or a menu over it when the window is too narrow for both. */
export function Pages({
  pages,
  active,
  disabled,
  onOpen,
  onApply,
  layers,
}: {
  readonly pages: readonly DesignPage[]
  readonly active: DesignPage
  readonly disabled: boolean
  readonly onOpen: (pageId: DesignPageId) => void
  readonly onApply: (title: string, operations: readonly DesignOperation[]) => Promise<boolean>
  /** Shown under the list, or behind a button in a narrow window. Null when no screen is selected. */
  readonly layers: React.ReactNode
}) {
  const [dialog, setDialog] = useState<PageDialog | null>(null)
  const close = () => setDialog(null)
  const addPage = async () => {
    const pageId = designPageIdSchema.make(crypto.randomUUID())
    if (await onApply("Couldn't add the page", [{ _tag: 'addPage', pageId, name: nextName('Page', pages) }]))
      onOpen(pageId)
  }

  return (
    <>
      <div className="hidden min-h-0 w-60 shrink-0 flex-col border-r @4xl/editor:flex">
        <nav aria-label="Pages" className="flex max-h-2/5 shrink-0 flex-col overflow-y-auto p-2">
          <div className="text-muted-foreground flex items-center justify-between px-2 py-1 text-xs">
            Pages
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Add page"
              disabled={disabled}
              focusableWhenDisabled
              onClick={() => void addPage()}
            >
              <Plus />
            </Button>
          </div>
          <ul className="flex flex-col gap-px">
            {pages.map(page => (
              <li
                key={page.id}
                className={cn(
                  'group/page hover:bg-muted flex items-center rounded-md pr-1',
                  page.id === active.id && 'bg-muted',
                )}
              >
                <button
                  type="button"
                  aria-current={page.id === active.id ? 'page' : undefined}
                  className="focus-visible:ring-ring min-w-0 flex-1 truncate rounded-md px-2 py-1.5 text-left text-[13px] outline-none focus-visible:ring-2"
                  onClick={() => onOpen(page.id)}
                >
                  {page.name}
                </button>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Actions for ${page.name}`}
                        className="opacity-0 group-focus-within/page:opacity-100 group-hover/page:opacity-100 data-popup-open:opacity-100"
                      />
                    }
                  >
                    <MoreHorizontal />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    <DropdownMenuItem onClick={() => setDialog({ kind: 'rename', page })}>Rename</DropdownMenuItem>
                    <DropdownMenuItem
                      variant="destructive"
                      disabled={pages.length === 1}
                      onClick={() => setDialog({ kind: 'delete', page })}
                    >
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            ))}
          </ul>
        </nav>
        {layers}
      </div>
      <div className="absolute top-3 left-3 z-10 flex gap-2 @4xl/editor:hidden">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={`Pages, ${active.name}`}
                className="max-w-48"
              />
            }
          >
            <span className="truncate">{active.name}</span>
            <ChevronDown />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-44">
            <DropdownMenuRadioGroup value={active.id}>
              {pages.map(page => (
                <DropdownMenuRadioItem key={page.id} value={page.id} closeOnClick onClick={() => onOpen(page.id)}>
                  {page.name}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={disabled} onClick={() => void addPage()}>
              Add page
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setDialog({ kind: 'rename', page: active })}>Rename page</DropdownMenuItem>
            <DropdownMenuItem
              variant="destructive"
              disabled={pages.length === 1}
              onClick={() => setDialog({ kind: 'delete', page: active })}
            >
              Delete page
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {layers !== null && (
          <Popover>
            <PopoverTrigger render={<Button type="button" variant="outline" size="sm" />}>
              <LayersIcon data-icon="inline-start" />
              Layers
            </PopoverTrigger>
            <PopoverContent align="start" className="flex max-h-96 w-64 flex-col p-0">
              {layers}
            </PopoverContent>
          </Popover>
        )}
      </div>
      {dialog?.kind === 'rename' && (
        <RenameDialog
          title="Rename page"
          name={dialog.page.name}
          onRename={name =>
            void onApply("Couldn't rename the page", [{ _tag: 'renamePage', pageId: dialog.page.id, name }])
          }
          onClose={close}
        />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteDialog
          title={`Delete ${dialog.page.name}?`}
          description="Its screens and all their versions are deleted too. This can't be undone."
          onDelete={() => void onApply("Couldn't delete the page", [{ _tag: 'removePage', pageId: dialog.page.id }])}
          onClose={close}
        />
      )}
    </>
  )
}
