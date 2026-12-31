import { designScreenUrl, designThumbnailUrl } from '@watchtower/shared/rpc/design'
import type { DesignScreen } from '@watchtower/shared/schemas/design'
import { useState } from 'react'

import { cn } from '@/renderer/platform/lib/utils'

/** Shows a screen at its own size; scale it from outside. Never interactive: it holds HTML nobody reviewed. */
export function ScreenFrame({
  screensUrl,
  screen,
  version,
}: {
  readonly screensUrl: string
  readonly screen: DesignScreen
  readonly version: number
}) {
  const url = designScreenUrl(screensUrl, screen.id, version)
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null)
  return (
    <iframe
      // A new address on the same frame would add an entry to the window's history.
      key={url}
      src={url}
      title={screen.name}
      sandbox=""
      // A scrollbar would take room that a phone gives to the content.
      scrolling="no"
      referrerPolicy="no-referrer"
      inert
      tabIndex={-1}
      onLoad={() => setLoadedUrl(url)}
      className={cn('pointer-events-none block border-0 bg-white', loadedUrl !== url && 'opacity-0')}
      style={{ width: screen.width, height: screen.height }}
    />
  )
}

/** The screen's small image, stretched over its container. Renders nothing until one exists. */
export function ScreenImage({ screensUrl, screen }: { readonly screensUrl: string; readonly screen: DesignScreen }) {
  if (screen.thumbnailVersion === null) return null
  return (
    <img
      src={designThumbnailUrl(screensUrl, screen, screen.thumbnailVersion)}
      alt=""
      decoding="async"
      draggable={false}
      className="pointer-events-none block size-full"
    />
  )
}
