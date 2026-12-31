import type { DesignScreen } from '@watchtower/shared/schemas/design'
import { useCallback, useState } from 'react'

import { cn } from '@/renderer/platform/lib/utils'

import type { ScreenCopy } from './design-editor'
import { adoptStyles, FRAME_OUTLINES, guardedHtml } from './document'

/**
 * Shows the copy of a screen that is edited. The app reaches into this page to read and change it, so the page has the
 * app's origin and must never get scripts: do not add `allow-scripts` here. Give it `copy.load` as its key.
 */
export function EditableScreen({
  screensUrl,
  screen,
  copy,
  live,
  typing,
  onAttach,
  onMount,
}: {
  readonly screensUrl: string
  readonly screen: DesignScreen
  readonly copy: ScreenCopy
  readonly live: boolean
  readonly typing: boolean
  readonly onAttach: (copy: ScreenCopy, document: Document) => void
  /** Returns what to do when the page goes. */
  readonly onMount: (copy: ScreenCopy) => () => void
}) {
  // A new address after the server restarted must not load the page again, without the edits made since.
  const [html] = useState(() => guardedHtml(copy.html, screensUrl))
  const watch = useCallback(
    (element: HTMLIFrameElement | null) => {
      if (!element) return
      return onMount(copy)
    },
    [copy, onMount],
  )
  return (
    <iframe
      ref={watch}
      srcDoc={html}
      title={screen.name}
      sandbox="allow-same-origin"
      scrolling="no"
      referrerPolicy="no-referrer"
      tabIndex={-1}
      onLoad={({ currentTarget: { contentDocument } }) => {
        if (!contentDocument) return
        adoptStyles(contentDocument, FRAME_OUTLINES)
        onAttach(copy, contentDocument)
      }}
      className={cn(
        'absolute inset-0 block size-full border-0 bg-white',
        typing ? 'pointer-events-auto z-10' : 'pointer-events-none',
        !live && 'opacity-0',
      )}
    />
  )
}
