import type { DesignScreen } from '@watchtower/shared/schemas/design'
import { useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { Textarea } from '@/renderer/components/ui/textarea'

import type { CanvasPlace } from './canvas-tools'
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
  const { html, save } = useHtml(place, screen)
  const [draft, setDraft] = useState<{ readonly from: string; readonly text: string } | null>(null)
  if (html === null) return <p className="text-muted-foreground p-3 text-xs">Opening the screen…</p>
  const text = draft?.text ?? html
  const changed = draft !== null && draft.text !== html
  const apply = () => {
    if (!changed) return
    save(draft.text)
    setDraft(null)
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
      <Textarea
        aria-label={selectedKey === null ? 'HTML of the screen' : 'HTML of the layer'}
        value={text}
        spellCheck={false}
        className="min-h-0 flex-1 resize-none rounded-md font-mono text-xs leading-5 md:text-xs"
        onChange={event => setDraft({ from: draft?.from ?? html, text: event.currentTarget.value })}
        onKeyDown={event => {
          if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
          event.preventDefault()
          apply()
        }}
      />
      {changed && draft.from !== html && (
        <p className="text-muted-foreground text-xs">This HTML changed while you were typing. Applying replaces it.</p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={!changed} onClick={() => setDraft(null)}>
          Discard
        </Button>
        <Button type="button" size="sm" disabled={!changed} onClick={apply}>
          Apply
        </Button>
      </div>
    </div>
  )
}
