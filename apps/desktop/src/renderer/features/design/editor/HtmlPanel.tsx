import type { DesignScreen } from '@watchtower/shared/schemas/design'

import { Button } from '@/renderer/components/ui/button'
import { Textarea } from '@/renderer/components/ui/textarea'

import type { CanvasPlace } from './canvas-commands'
import { Opening } from './Opening'
import { useHtml } from './use-panels'

/** The HTML of what is selected. It changes the screen only when the user applies it. */
export function HtmlPanel({
  place,
  screen,
  selectedKey,
}: {
  readonly place: CanvasPlace
  readonly screen: DesignScreen
  readonly selectedKey: string | null
}) {
  const { html, text, changed, problem, outdated, write, discard, apply } = useHtml(place, screen, selectedKey)
  if (html === null || text === null) return <Opening place={place} screen={screen} />
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
      <Textarea
        aria-label={selectedKey === null ? 'HTML of the screen' : 'HTML of the layer'}
        aria-invalid={problem !== null}
        value={text}
        spellCheck={false}
        className="min-h-0 flex-1 resize-none rounded-md font-mono text-xs leading-5 md:text-xs"
        onChange={event => write(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            // Leaves the field; the panel closes with the next one.
            event.stopPropagation()
            event.currentTarget.closest<HTMLElement>('aside')?.focus()
          } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault()
            apply()
          }
        }}
      />
      {problem !== null && (
        <p role="alert" className="text-destructive text-xs">
          {problem}
        </p>
      )}
      {outdated && (
        <p className="text-muted-foreground text-xs">This HTML changed while you were typing. Applying replaces it.</p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={!changed} onClick={discard}>
          Discard
        </Button>
        <Button type="button" size="sm" disabled={!changed || problem !== null} onClick={apply}>
          Apply
        </Button>
      </div>
    </div>
  )
}
