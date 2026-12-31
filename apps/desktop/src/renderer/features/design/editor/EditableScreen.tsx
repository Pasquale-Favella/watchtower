import type { DesignScreen } from '@watchtower/shared/schemas/design'
import { useCallback } from 'react'

import { cn } from '@/renderer/platform/lib/utils'

import type { ScreenCopy } from './design-editor'
import { adoptStyles, FRAME_OUTLINES } from './document'

/**
 * Shows the copy of a screen that is edited. The app reaches into this page to read and change it, so the page has the
 * app's origin and must never get scripts: do not add `allow-scripts` here.
 */
export function EditableScreen({
  screen,
  copy,
  live,
  typing,
  onAttach,
  onMount,
}: {
  readonly screen: DesignScreen
  readonly copy: ScreenCopy
  readonly live: boolean
  readonly typing: boolean
  readonly onAttach: (copy: ScreenCopy, document: Document) => void
  /** Returns what to do when the page goes. */
  readonly onMount: (copy: ScreenCopy) => () => void
}) {
  const watch = useCallback(
    (element: HTMLIFrameElement | null) => {
      if (!element) return
      return onMount(copy)
    },
    [copy, onMount],
  )
  return (
    <iframe
      key={copy.load}
      ref={watch}
      srcDoc={copy.html}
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
