import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { cva } from 'class-variance-authority'
import type * as React from 'react'
import { createContext, use, useMemo, useRef } from 'react'

import { cn } from '@/renderer/platform/lib/utils'

import {
  clampResizableSize,
  dragResizeTarget,
  keyboardResizeTarget,
  type ResizableEdge,
  type ResizableOrientation,
} from './resizable-math'

interface ResizablePanelContextValue {
  readonly size: number
  readonly minSize: number
  readonly maxSize: number | undefined
  readonly orientation: ResizableOrientation
  readonly edge: ResizableEdge
  readonly step: number
  readonly disabled: boolean
  readonly panel: React.RefObject<HTMLElement | null>
  /** Applies the panel's bounds and `clampSize`. */
  readonly clamp: (size: number) => number
  readonly commit: (size: number) => void
}

const ResizablePanelContext = createContext<ResizablePanelContextValue | null>(null)

type ResizablePanelProps = Omit<useRender.ComponentProps<'div'>, 'ref'> & {
  /** With `render` it may be any element, such as an aside. */
  readonly ref?: React.Ref<HTMLElement> | undefined
  /** Committed pixels: width of a horizontal panel, height of a vertical one. */
  readonly size: number
  /** Once per keyboard step or finished drag. A drag moves the panel without it. */
  readonly onSizeChange: (size: number) => void
  readonly minSize: number
  readonly maxSize?: number | undefined
  /** Adds layout knowledge, such as the space left beside the panel. */
  readonly clampSize?: ((size: number, panel: HTMLElement) => number) | undefined
  readonly orientation?: ResizableOrientation | undefined
  /** Defaults to start, the left edge of a panel docked on the right. */
  readonly edge?: ResizableEdge | undefined
  /** Pixels per arrow key press. */
  readonly step?: number | undefined
  /** A fixed panel, such as a maximized one, ignores `size` and shows no handle. */
  readonly disabled?: boolean | undefined
}

/** The caller owns the size. While dragging the panel moves itself directly, then reports through `onSizeChange`. */
function ResizablePanel({
  size,
  onSizeChange,
  minSize,
  maxSize,
  clampSize,
  orientation = 'horizontal',
  edge = 'start',
  step = 16,
  disabled = false,
  render,
  ref,
  className,
  style,
  ...props
}: ResizablePanelProps) {
  const panel = useRef<HTMLElement | null>(null)
  const context = useMemo<ResizablePanelContextValue>(() => {
    const clamp = (requested: number): number => {
      const element = panel.current
      return element && clampSize ? clampSize(requested, element) : clampResizableSize(requested, minSize, maxSize)
    }
    return {
      size,
      minSize,
      maxSize,
      orientation,
      edge,
      step,
      disabled,
      panel,
      clamp,
      commit: requested => {
        const next = clamp(requested)
        if (Number.isFinite(next)) onSizeChange(next)
      },
    }
  }, [clampSize, disabled, edge, maxSize, minSize, onSizeChange, orientation, size, step])
  const dimension =
    orientation === 'horizontal' ? { size: 'width', min: 'minWidth' } : { size: 'height', min: 'minHeight' }
  const element = useRender({
    defaultTagName: 'div',
    ref: ref ? [panel, ref] : panel,
    render,
    props: mergeProps<'div'>(
      {
        'data-slot': 'resizable-panel',
        'data-orientation': orientation,
        'data-disabled': disabled || undefined,
        className: cn('relative', className),
        style: disabled ? style : { [dimension.size]: size, [dimension.min]: minSize, ...style },
      } as React.ComponentProps<'div'>,
      props,
    ),
  })
  return <ResizablePanelContext value={context}>{element}</ResizablePanelContext>
}

const resizableHandleVariants = cva(
  'absolute z-10 touch-none outline-none hover:bg-primary/30 focus-visible:bg-primary/40',
  {
    variants: {
      orientation: {
        horizontal: 'inset-y-0 w-1 cursor-col-resize',
        vertical: 'inset-x-0 h-1 cursor-row-resize',
      },
      edge: { start: '', end: '' },
    },
    compoundVariants: [
      { orientation: 'horizontal', edge: 'start', className: '-left-0.5' },
      { orientation: 'horizontal', edge: 'end', className: '-right-0.5' },
      { orientation: 'vertical', edge: 'start', className: '-top-0.5' },
      { orientation: 'vertical', edge: 'end', className: '-bottom-0.5' },
    ],
  },
)

function usePanelContext(): ResizablePanelContextValue {
  const context = use(ResizablePanelContext)
  if (!context) throw new Error('ResizableHandle must be rendered inside a ResizablePanel.')
  return context
}

/** WAI-ARIA window splitter; its value is the panel size in pixels. */
function ResizableHandle({ className, render, ...props }: useRender.ComponentProps<'div'>) {
  const panel = usePanelContext()
  const horizontal = panel.orientation === 'horizontal'
  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const element = panel.panel.current
    if (event.button !== 0 || element === null) return
    event.preventDefault()
    const handle = event.currentTarget
    const startCoordinate = horizontal ? event.clientX : event.clientY
    const bounds = element.getBoundingClientRect()
    const startSize = horizontal ? bounds.width : bounds.height
    let latest = startSize
    handle.setPointerCapture(event.pointerId)
    const move = (moveEvent: PointerEvent) => {
      const coordinate = horizontal ? moveEvent.clientX : moveEvent.clientY
      latest = panel.clamp(dragResizeTarget(startSize, startCoordinate, coordinate, panel.edge))
      element.style[horizontal ? 'width' : 'height'] = `${latest}px`
    }
    const finish = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', finish)
      handle.removeEventListener('pointercancel', finish)
      panel.commit(latest)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', finish)
    handle.addEventListener('pointercancel', finish)
  }
  const keyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = keyboardResizeTarget(event.key, panel.size, panel)
    if (target === null) return
    event.preventDefault()
    panel.commit(target)
  }
  return useRender({
    defaultTagName: 'div',
    enabled: !panel.disabled,
    render,
    props: mergeProps<'div'>(
      {
        role: 'separator',
        tabIndex: 0,
        // A separator's orientation is its own: a horizontally resized panel has a vertical handle.
        'aria-orientation': horizontal ? 'vertical' : 'horizontal',
        'aria-valuemin': panel.minSize,
        'aria-valuemax': panel.maxSize,
        'aria-valuenow': Math.round(panel.size),
        'data-slot': 'resizable-handle',
        'data-orientation': panel.orientation,
        'data-edge': panel.edge,
        onPointerDown: startResize,
        onKeyDown: keyDown,
        className: cn(resizableHandleVariants({ orientation: panel.orientation, edge: panel.edge }), className),
      } as React.ComponentProps<'div'>,
      props,
    ),
  })
}

export { ResizableHandle, ResizablePanel }
