import type { DesignScreen } from '@watchtower/shared/schemas/design'

import { screenCountLabel, screenStatus } from './design-text'
import { StatusBadge } from './StatusBadge'

/** Holds the place of the screen panel while no screen is selected, so opening that one never moves the canvas. */
export function PagePanel({
  name,
  screens,
  onOpen,
}: {
  readonly name: string
  readonly screens: readonly DesignScreen[]
  readonly onOpen: (screen: DesignScreen) => void
}) {
  return (
    <aside aria-label={`Page ${name}`} className="flex w-72 shrink-0 flex-col border-l">
      <div className="border-b p-3">
        <h2 className="truncate text-sm leading-6 font-medium">{name}</h2>
        <p className="text-muted-foreground mt-1 text-xs">{screenCountLabel(screens.length)}</p>
      </div>
      {screens.length === 0 ? (
        <p className="text-muted-foreground p-3 text-xs">Add a blank screen or import an HTML file.</p>
      ) : (
        <ul aria-label="Screens" className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto p-2">
          {screens.map(screen => (
            <li key={screen.id} className="shrink-0 [contain-intrinsic-size:auto_32px] [content-visibility:auto]">
              <button
                type="button"
                className="hover:bg-muted focus-visible:ring-ring flex h-8 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-inset"
                onClick={() => onOpen(screen)}
              >
                <span className="truncate">{screen.name}</span>
                <StatusBadge status={screenStatus(screen)} className="shrink-0" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  )
}
