import type { DesignLibrary } from '@watchtower/shared/schemas/design-library'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import { type RefObject, useRef, useState } from 'react'

import { RemoteBoundary } from '@/renderer/components/blocks/RemoteBoundary'
import { Button } from '@/renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/renderer/components/ui/dialog'
import { cn } from '@/renderer/platform/lib/utils'

import { screenCountLabel } from '../design-text'
import type { OutdatedScreen } from './outdated-screens'
import { useOutdatedCount, useOutdatedScreens, useReviewing, useUpdatedScreen, useUpdateScreens } from './use-library'

/** Says that screens still show the library as it was, and lets the user look before they change. */
export function UpdateScreens({
  library,
  page,
}: {
  readonly library: DesignLibrary
  /** Takes the focus when the notice went away. */
  readonly page: RefObject<HTMLElement | null>
}) {
  const count = useOutdatedCount(library.projectId)
  const [open, setOpen] = useReviewing()
  const button = useRef<HTMLButtonElement>(null)
  if (count.screens === 0 && !open) return null
  const where = count.designs === 1 ? '1 design' : `${count.designs} designs`
  return (
    <div role="status" className="flex items-center gap-3 border-b px-6 py-2.5 text-[13px]">
      <p className="min-w-0 flex-1">
        {screenCountLabel(count.screens)} in {where} {count.screens === 1 ? 'shows' : 'show'} older components or
        tokens.
      </p>
      <Button ref={button} type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        See the difference
      </Button>
      {open && (
        <UpdateDialog
          library={library}
          nextFocus={isUpdated => (isUpdated ? page.current : button.current)}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  )
}

function UpdateDialog({
  library,
  nextFocus,
  onClose,
}: {
  readonly library: DesignLibrary
  readonly nextFocus: (isUpdated: boolean) => HTMLElement | null
  readonly onClose: () => void
}) {
  const isUpdated = useRef(false)
  const screens = useOutdatedScreens(library.projectId)
  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="sm:max-w-4xl" finalFocus={() => nextFocus(isUpdated.current)}>
        <DialogHeader>
          <DialogTitle>Update screens</DialogTitle>
          <DialogDescription>
            Each screen gets a new version. What you changed by hand in a copy of a component stays.
          </DialogDescription>
        </DialogHeader>
        <RemoteBoundary remote={screens} loadingLabel="Loading screens…">
          {items => (
            <Choice
              library={library}
              items={items}
              onUpdated={() => {
                isUpdated.current = true
                onClose()
              }}
              onClose={onClose}
            />
          )}
        </RemoteBoundary>
      </DialogContent>
    </Dialog>
  )
}

function Choice({
  library,
  items,
  onUpdated,
  onClose,
}: {
  readonly library: DesignLibrary
  readonly items: readonly OutdatedScreen[]
  readonly onUpdated: () => void
  readonly onClose: () => void
}) {
  const { update, left } = useUpdateScreens()
  /** Only what the user turned around; an approved screen starts unchosen. */
  const [turned, setTurned] = useState<ReadonlySet<string>>(new Set())
  const [shownId, setShownId] = useState<string | null>(null)
  const shown = items.find(({ screen }) => screen.id === shownId) ?? items[0]
  const isChosen = ({ screen }: OutdatedScreen) => (screen.approvedVersion === null) !== turned.has(screen.id)
  const chosen = items.filter(isChosen)
  if (!shown) return <p className="text-muted-foreground py-8 text-center text-sm">Every screen is up to date.</p>
  return (
    <>
      <div className="flex h-[26rem] min-h-0 gap-4">
        <ul aria-label="Screens to update" className="-ml-2 flex w-60 shrink-0 flex-col gap-px overflow-y-auto">
          {items.map(item => (
            <li
              key={item.screen.id}
              className={cn('hover:bg-muted flex items-center gap-2 rounded-md px-2', item === shown && 'bg-muted')}
            >
              <input
                type="checkbox"
                className="size-3.5 shrink-0"
                aria-label={`Update ${item.screen.name}`}
                checked={isChosen(item)}
                onChange={() =>
                  setTurned(current => {
                    const next = new Set(current)
                    if (!next.delete(item.screen.id)) next.add(item.screen.id)
                    return next
                  })
                }
              />
              <button
                type="button"
                aria-pressed={item === shown}
                className="focus-visible:ring-ring min-w-0 flex-1 rounded-sm py-1.5 text-left outline-none focus-visible:ring-2"
                onClick={() => setShownId(item.screen.id)}
              >
                <span className="block truncate text-[13px]">{item.screen.name}</span>
                <span className="text-muted-foreground block truncate text-xs">
                  {item.designName}
                  {item.screen.approvedVersion !== null && ', approved'}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <Difference key={shown.screen.id} projectId={library.projectId} item={shown} />
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          Not now
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={left !== null || chosen.length === 0}
          onClick={() =>
            void update(library, chosen).then(done => {
              if (done) onUpdated()
            })
          }
        >
          {left !== null ? `Updating, ${left} left…` : `Update ${screenCountLabel(chosen.length)}`}
        </Button>
      </DialogFooter>
    </>
  )
}

const VIEW = { width: 290, height: 380 }

function Difference({ projectId, item: { screen } }: { readonly projectId: ProjectId; readonly item: OutdatedScreen }) {
  const pages = useUpdatedScreen(projectId, screen)
  const scale = Math.min(VIEW.width / screen.width, VIEW.height / screen.height)
  return (
    <div className="min-w-0 flex-1">
      <RemoteBoundary remote={pages} loadingLabel="Loading the difference…">
        {({ before, after }) => (
          <div className="flex justify-center gap-6">
            {[
              { title: 'Now', html: before },
              { title: 'Updated', html: after },
            ].map(({ title, html }) => (
              <figure key={title} className="flex flex-col gap-2">
                <figcaption className="text-muted-foreground text-xs">{title}</figcaption>
                <span
                  className="block overflow-hidden rounded-md border"
                  style={{ width: screen.width * scale, height: screen.height * scale }}
                >
                  <iframe
                    srcDoc={html}
                    title={`${title}: ${screen.name}`}
                    sandbox=""
                    scrolling="no"
                    referrerPolicy="no-referrer"
                    inert
                    tabIndex={-1}
                    className="pointer-events-none block origin-top-left border-0 bg-white"
                    style={{ width: screen.width, height: screen.height, transform: `scale(${scale})` }}
                  />
                </span>
              </figure>
            ))}
          </div>
        )}
      </RemoteBoundary>
    </div>
  )
}
