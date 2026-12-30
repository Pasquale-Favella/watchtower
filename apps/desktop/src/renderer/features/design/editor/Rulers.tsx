import type { DesignPageId } from '@watchtower/shared/schemas/design'
import { useState } from 'react'

import { cn } from '@/renderer/platform/lib/utils'

import type { GuideAxis } from './geometry'
import { RULER_SIZE, useRulers } from './use-rulers'

interface Dragged {
  readonly axis: GuideAxis
  /** Null for a new one. */
  readonly from: number | null
  /** Null over the ruler, where letting go takes the guide away. */
  readonly at: number | null
}

/** Rulers along the canvas. Dragging out of one makes a guide that layers and screens snap to. */
export function Rulers({ pageId }: { readonly pageId: DesignPageId }) {
  const { attach, guides, placeAt, add, move } = useRulers(pageId)
  const [dragged, setDragged] = useState<Dragged | null>(null)

  const follow = (axis: GuideAxis, from: number | null) => (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const element = event.currentTarget
    const container = element.closest('[data-rulers]')
    if (!container) return
    element.setPointerCapture(event.pointerId)
    let at: number | null = from
    const onMove = (next: PointerEvent) => {
      const { left, top } = container.getBoundingClientRect()
      const distance = axis === 'x' ? next.clientX - left : next.clientY - top
      at = distance < RULER_SIZE ? null : placeAt(axis, distance)
      setDragged({ axis, from, at })
    }
    const onEnd = (last: Event) => {
      element.removeEventListener('pointermove', onMove)
      element.removeEventListener('pointerup', onEnd)
      element.removeEventListener('pointercancel', onEnd)
      setDragged(null)
      if (last.type === 'pointercancel') return
      if (from !== null) move(axis, from, at)
      else if (at !== null) add(axis, at)
    }
    element.addEventListener('pointermove', onMove)
    element.addEventListener('pointerup', onEnd)
    element.addEventListener('pointercancel', onEnd)
  }

  return (
    <div ref={attach} data-rulers className="pointer-events-none absolute inset-0 overflow-clip">
      {(['x', 'y'] as const).flatMap(axis =>
        guides[axis].map((at, index) => (
          <GuideHandle
            // eslint-disable-next-line @eslint-react/no-array-index-key -- A guide keeps its turn when it moves, and the keyboard must stay on it.
            key={`${axis}${index}`}
            axis={axis}
            at={dragged?.axis === axis && dragged.from === at ? dragged.at : at}
            onPointerDown={follow(axis, at)}
            onMove={to => move(axis, at, to)}
            name={at}
          />
        )),
      )}
      {dragged && dragged.from === null && dragged.at !== null && <GuideLine axis={dragged.axis} at={dragged.at} />}
      <canvas
        aria-hidden
        data-axis="x"
        className="bg-background text-muted-foreground border-border pointer-events-auto absolute top-0 left-0 h-5 w-full cursor-row-resize touch-none"
        onPointerDown={follow('y', null)}
      />
      <canvas
        aria-hidden
        data-axis="y"
        className="bg-background text-muted-foreground border-border pointer-events-auto absolute top-0 left-0 h-full w-5 cursor-col-resize touch-none"
        onPointerDown={follow('x', null)}
      />
      <div aria-hidden className="bg-background absolute top-0 left-0 size-5 border-r border-b" />
    </div>
  )
}

const placeStyle = (axis: GuideAxis, at: number): React.CSSProperties =>
  axis === 'x'
    ? { left: `calc(var(--camera-x) + ${at}px * var(--camera-zoom))` }
    : { top: `calc(var(--camera-y) + ${at}px * var(--camera-zoom))` }

function GuideLine({ axis, at }: { readonly axis: GuideAxis; readonly at: number }) {
  return (
    <div
      aria-hidden
      className={cn('bg-destructive absolute', axis === 'x' ? 'inset-y-0 w-px' : 'inset-x-0 h-px')}
      style={placeStyle(axis, at)}
    >
      <span className="bg-destructive absolute top-6 left-6 rounded px-1 text-[11px] text-white tabular-nums">
        {at}
      </span>
    </div>
  )
}

function GuideHandle({
  axis,
  at,
  name,
  onPointerDown,
  onMove,
}: {
  readonly axis: GuideAxis
  readonly at: number | null
  readonly name: number
  readonly onPointerDown: (event: React.PointerEvent<HTMLElement>) => void
  readonly onMove: (at: number | null) => void
}) {
  return (
    <button
      type="button"
      aria-label={`Guide at ${name}, ${axis === 'x' ? 'from the left' : 'from the top'}`}
      className={cn(
        'group/guide pointer-events-auto absolute touch-none outline-none',
        axis === 'x'
          ? 'inset-y-0 w-[7px] -translate-x-[3px] cursor-col-resize'
          : 'inset-x-0 h-[7px] -translate-y-[3px] cursor-row-resize',
        at === null && 'opacity-0',
      )}
      style={placeStyle(axis, at ?? name)}
      onPointerDown={onPointerDown}
      onKeyDown={event => {
        const by = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key]
        if (event.key === 'Delete' || event.key === 'Backspace') onMove(null)
        else if (by !== undefined) onMove(name + by * (event.shiftKey ? 10 : 1))
        else return
        event.preventDefault()
      }}
    >
      <span
        className={cn(
          'bg-destructive/60 group-hover/guide:bg-destructive group-focus-visible/guide:bg-destructive absolute',
          axis === 'x' ? 'inset-y-0 left-[3px] w-px' : 'inset-x-0 top-[3px] h-px',
        )}
      />
    </button>
  )
}
