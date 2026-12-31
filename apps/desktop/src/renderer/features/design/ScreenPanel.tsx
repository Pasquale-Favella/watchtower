import {
  type DesignOperation,
  type DesignScreen,
  type DesignScreenStatus,
  designScreenStatusSchema,
} from '@watchtower/shared/schemas/design'
import * as Schema from 'effect/Schema'
import { Pencil, Trash2, X } from 'lucide-react'
import { useRef, useState } from 'react'

import { RemoteBoundary } from '@/renderer/components/blocks/RemoteBoundary'
import { Button } from '@/renderer/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/renderer/components/ui/tabs'
import { useTick } from '@/renderer/platform/hooks/use-tick'
import { cn } from '@/renderer/platform/lib/utils'

import { DeleteDialog } from './DeleteDialog'
import { authorLabel, editedLabel, screenStatus, STATUS_LABEL, WARNING_TEXT } from './design-text'
import type { CanvasPlace } from './editor/canvas-commands'
import { HtmlPanel } from './editor/HtmlPanel'
import { Inspector } from './editor/Inspector'
import { usePanelTab } from './editor/use-panels'
import { RenameDialog } from './RenameDialog'
import { useRetryScreenVersions, useScreenVersions } from './use-designs'

const isTab = Schema.is(Schema.Literals(['style', 'html', 'versions']))
const STATUSES = designScreenStatusSchema.literals
const isStatus = Schema.is(designScreenStatusSchema)

export function ScreenPanel({
  place,
  screen,
  selectedKey,
  previewed,
  onPreview,
  onApply,
  onLeave,
  onClose,
}: {
  readonly place: CanvasPlace
  readonly screen: DesignScreen
  /** Null for the whole screen. */
  readonly selectedKey: string | null
  /** The version shown on the canvas. */
  readonly previewed: number
  readonly onPreview: (version: number | null) => void
  readonly onApply: (title: string, operations: readonly DesignOperation[]) => Promise<boolean>
  /** Goes back to the canvas and keeps the selection. */
  readonly onLeave: () => void
  readonly onClose: () => void
}) {
  const versions = useScreenVersions(place.designId, screen.id)
  const retry = useRetryScreenVersions(place.designId, screen.id)
  const { tab, setTab } = usePanelTab()
  const older = previewed !== screen.version
  const panel = useRef<HTMLElement>(null)
  const nowMs = useTick(60_000)
  const [dialog, setDialog] = useState<'rename' | 'delete' | null>(null)
  const close = () => setDialog(null)
  const setStatus = (status: DesignScreenStatus) =>
    onApply("Couldn't change the status", [
      {
        _tag: 'setStatus',
        screenId: screen.id,
        baseVersion: screen.version,
        width: screen.width,
        height: screen.height,
        status,
      },
    ])

  /** For actions whose button goes away with them. */
  const keepFocus = () => panel.current?.focus()
  const showNewest = () => {
    onPreview(null)
    keepFocus()
  }
  const approve = async () => {
    if (await setStatus('approved')) keepFocus()
  }
  const restore = async (version: number) => {
    const operation = {
      _tag: 'restoreVersion',
      screenId: screen.id,
      baseVersion: screen.version,
      version,
    } as const
    if (await onApply("Couldn't restore the version", [operation])) showNewest()
  }

  const remove = async () => {
    if (await onApply("Couldn't delete the screen", [{ _tag: 'removeScreen', screenId: screen.id }])) onClose()
  }

  return (
    <aside
      aria-label={`Screen ${screen.name}`}
      ref={panel}
      tabIndex={-1}
      className="absolute inset-0 flex flex-col outline-none"
      onKeyDown={event => {
        // Menus and dialogs opened from here close themselves.
        if (event.key !== 'Escape' || !(event.target instanceof Element)) return
        if (!event.currentTarget.contains(event.target)) return
        if (selectedKey !== null || event.target.matches('input, textarea')) onLeave()
        else onClose()
      }}
    >
      <div className="flex flex-col gap-3 border-b p-3">
        <div className="flex items-center gap-1">
          <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{screen.name}</h2>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Rename screen"
            onClick={() => setDialog('rename')}
          >
            <Pencil />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Delete screen"
            onClick={() => setDialog('delete')}
          >
            <Trash2 />
          </Button>
          <Button type="button" variant="ghost" size="icon-xs" aria-label="Close screen details" onClick={onClose}>
            <X />
          </Button>
        </div>
        <p className="text-muted-foreground text-xs tabular-nums">
          {screen.width} × {screen.height}
        </p>
        <Select
          value={screen.status}
          disabled={older}
          onValueChange={value => {
            if (isStatus(value)) void setStatus(value)
          }}
        >
          <SelectTrigger size="sm" aria-label="Status" className="w-full">
            <SelectValue>{STATUS_LABEL[screen.status]}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {STATUSES.map(status => (
              <SelectItem key={status} value={status}>
                {STATUS_LABEL[status]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {older && (
          <div className="text-muted-foreground flex items-center justify-between gap-2 text-xs">
            You are looking at version {previewed}.
            <Button type="button" variant="outline" size="xs" onClick={showNewest}>
              Show version {screen.version}
            </Button>
          </div>
        )}
        {!older && screenStatus(screen) === 'changed' && (
          <div className={cn(WARNING_TEXT, 'flex items-center justify-between gap-2 text-xs')}>
            You approved version {screen.approvedVersion}.
            <Button type="button" variant="outline" size="xs" onClick={() => void approve()}>
              Approve version {screen.version}
            </Button>
          </div>
        )}
      </div>
      <Tabs
        value={tab}
        onValueChange={value => {
          if (isTab(value)) setTab(value)
        }}
        className="min-h-0 flex-1 gap-0"
      >
        <TabsList variant="line" className="w-full justify-start border-b px-2">
          <TabsTrigger value="style" className="flex-none text-xs">
            Style
          </TabsTrigger>
          <TabsTrigger value="html" className="flex-none text-xs">
            HTML
          </TabsTrigger>
          <TabsTrigger value="versions" className="flex-none text-xs">
            Versions
          </TabsTrigger>
        </TabsList>
        <TabsContent value="style" className="min-h-0 overflow-y-auto">
          {older ? <OlderVersion /> : <Inspector place={place} screen={screen} />}
        </TabsContent>
        <TabsContent value="html" className="flex min-h-0 flex-col">
          {older ? (
            <OlderVersion />
          ) : (
            <HtmlPanel key={selectedKey} place={place} screen={screen} selectedKey={selectedKey} />
          )}
        </TabsContent>
        <TabsContent value="versions" className="min-h-0 overflow-y-auto p-2">
          <RemoteBoundary remote={versions} onRetry={retry} loadingLabel="Loading versions…">
            {items => (
              <ul className="flex flex-col gap-px">
                {items.map(version => (
                  <li
                    key={version.number}
                    className={cn('hover:bg-muted rounded-md', version.number === previewed && 'bg-muted')}
                  >
                    <button
                      type="button"
                      aria-pressed={version.number === previewed}
                      className="focus-visible:ring-ring w-full rounded-md px-2 py-1.5 text-left outline-none focus-visible:ring-2"
                      onClick={() => onPreview(version.number === screen.version ? null : version.number)}
                    >
                      <span className="block text-[13px]">{version.summary}</span>
                      <span className="text-muted-foreground block text-xs">
                        Version {version.number}, {authorLabel(version.author)}, {editedLabel(version.createdAt, nowMs)}
                      </span>
                    </button>
                    {version.number === previewed && version.number !== screen.version && (
                      <div className="px-2 pb-2">
                        <Button type="button" variant="outline" size="xs" onClick={() => void restore(version.number)}>
                          Restore this version
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </RemoteBoundary>
        </TabsContent>
      </Tabs>
      {dialog === 'rename' && (
        <RenameDialog
          title="Rename screen"
          name={screen.name}
          onRename={name =>
            void onApply("Couldn't rename the screen", [{ _tag: 'updateScreen', screenId: screen.id, name }])
          }
          onClose={close}
        />
      )}
      {dialog === 'delete' && (
        <DeleteDialog
          title={`Delete ${screen.name}?`}
          description="All its versions are deleted too. This can't be undone."
          onDelete={() => void remove()}
          onClose={close}
        />
      )}
    </aside>
  )
}

function OlderVersion() {
  return (
    <p className="text-muted-foreground p-3 text-xs">
      You are looking at an older version. Show the newest one to edit it, or restore this one.
    </p>
  )
}
