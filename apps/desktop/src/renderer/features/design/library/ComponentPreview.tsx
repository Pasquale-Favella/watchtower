import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import { useState } from 'react'

import { cn } from '@/renderer/platform/lib/utils'

import { useComponentPage } from './use-library'

const PAGE = { width: 960, height: 720 }

/** A component at its own size, or smaller when it does not fit. Never interactive. */
export function ComponentPreview({
  projectId,
  mark,
  width,
  height,
  className,
}: {
  readonly projectId: ProjectId
  readonly mark: string
  readonly width: number
  readonly height: number
  readonly className?: string
}) {
  const html = useComponentPage(projectId, mark)
  const [scale, setScale] = useState<number | null>(null)
  return (
    <span
      aria-hidden
      className={cn('relative block overflow-hidden bg-[#f4f4f2]', className)}
      style={{ width, height }}
    >
      {html !== null && (
        <iframe
          srcDoc={html}
          title=""
          // The app measures this page, so it has the app's origin and must never get scripts.
          sandbox="allow-same-origin"
          scrolling="no"
          referrerPolicy="no-referrer"
          inert
          tabIndex={-1}
          onLoad={({ currentTarget: { contentDocument } }) => {
            const root = contentDocument?.body.firstElementChild?.getBoundingClientRect()
            if (root) setScale(Math.min(1, (width * 0.84) / (root.width || 1), (height * 0.8) / (root.height || 1)))
          }}
          className={cn('pointer-events-none absolute top-1/2 left-1/2 border-0', scale === null && 'opacity-0')}
          style={{ ...PAGE, transform: `translate(-50%, -50%) scale(${scale ?? 1})` }}
        />
      )}
    </span>
  )
}
