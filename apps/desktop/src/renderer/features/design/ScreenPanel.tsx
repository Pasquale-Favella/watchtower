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
import { useTick } from '@/renderer/platform/hooks/use-tick'
import { cn } from '@/renderer/platform/lib/utils'

import { DeleteDialog } from './DeleteDialog'
import { authorLabel, editedLabel, screenStatus, STATUS_LABEL, WARNING_TEXT } from './design-text'
import { RenameDialog } from './RenameDialog'
import { useRetryScreenVersions, useScreenVersions } from './use-designs'

const STATUSES = designScreenStatusSchema.literals
const isStatus = Schema.is(designScreenStatusSchema)

export function ScreenPanel({
  designId,
  screen,
  previewed,
  onPreview,
  onApply,
  onClose,
}: {
  readonly designId: Parameters<typeof useScreenVersions>[0]
  readonly screen: DesignScreen
  /** The version shown on the canvas. */
  readonly previewed: number
  readonly onPreview: (version: number | null) => void
  readonly onApply: (title: string, operations: readonly DesignOperation[]) => Promise<boolean>
  readonly onClose: () => void
}) {
  const versions = useScreenVersions(designId, screen.id)
  const retry = useRetryScreenVersions(designId, screen.id)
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
        if (event.key === 'Escape' && event.target instanceof Node && event.currentTarget.contains(event.target))
          onClose()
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
          disabled={previewed !== screen.version}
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
        {previewed !== screen.version && (
          <div className="text-muted-foreground flex items-center justify-between gap-2 text-xs">
            You are looking at version {previewed}.
            <Button type="button" variant="outline" size="xs" onClick={showNewest}>
              Show version {screen.version}
            </Button>
          </div>
        )}
        {previewed === screen.version && screenStatus(screen) === 'changed' && (
          <div className={cn(WARNING_TEXT, 'flex items-center justify-between gap-2 text-xs')}>
            You approved version {screen.approvedVersion}.
            <Button type="button" variant="outline" size="xs" onClick={() => void approve()}>
              Approve version {screen.version}
            </Button>
          </div>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2">
        <h3 className="text-muted-foreground px-2 py-1 text-xs">Versions</h3>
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
      </div>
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
