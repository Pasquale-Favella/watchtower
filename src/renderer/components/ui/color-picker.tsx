import * as React from 'react'

import { Input } from '@/renderer/components/ui/input'
import { hexToHsv, type HsvColor, hsvToHex, isHexColor } from '@/renderer/shared/lib/color'
import { cn } from '@/renderer/shared/lib/utils'

const clamp = (value: number): number => Math.min(1, Math.max(0, value))

/** How long keyboard and typed changes rest before they count as one finished change. */
const COMMIT_DELAY_MS = 600

/** Pointer capture for a drag surface: `move` runs on press and on every move, `end` once on release. */
function useDrag(move: (event: React.PointerEvent<HTMLDivElement>) => void, end: () => void) {
  const active = React.useRef<number | null>(null)
  const release = (event: React.PointerEvent<HTMLDivElement>) => {
    if (active.current !== event.pointerId) return
    active.current = null
    end()
  }
  return {
    onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
      if (active.current !== null || event.button !== 0) return
      active.current = event.pointerId
      event.currentTarget.setPointerCapture(event.pointerId)
      move(event)
    },
    onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
      if (active.current === event.pointerId) move(event)
    },
    onPointerUp: release,
    onPointerCancel: release,
  }
}

interface ColorPickerProps extends Omit<React.ComponentProps<'div'>, 'onChange'> {
  /** Names the controls for assistive technology, e.g. "Accent colour". */
  readonly label: string
  /** The colour as `#rrggbb`. */
  readonly value: string
  /** Called on every change before it is final: a pointer drag, a keyboard step or a valid typed hex. A caller can
   *  preview with it without saving. */
  readonly onChange: (hex: string) => void
  /** Called once per finished change: pointer release, or a keyboard or typed change once it has rested for a
   *  moment, focus has left the picker or the picker closes. Never once per keystroke. */
  readonly onChangeEnd: (hex: string) => void
}

/** A saturation and brightness plane, a hue slider and a hex field. Keyboard and pointer operable. */
function ColorPicker({ label, value, onChange, onChangeEnd, onBlur, className, ...props }: ColorPickerProps) {
  const [hsv, setHsv] = React.useState<HsvColor>(() => hexToHsv(value))
  const [hexDraft, setHexDraft] = React.useState<string | null>(null)
  const [seen, setSeen] = React.useState(value)
  const dragging = React.useRef(false)
  // The last keyboard or typed colour that has not been reported as finished yet, and the timer that will do so.
  const unsent = React.useRef<string | null>(null)
  const timer = React.useRef<number | undefined>(undefined)
  const reportEnd = React.useRef(onChangeEnd)
  React.useEffect(() => {
    reportEnd.current = onChangeEnd
  })
  const flush = React.useCallback(() => {
    window.clearTimeout(timer.current)
    const hex = unsent.current
    unsent.current = null
    if (hex !== null) reportEnd.current(hex)
  }, [])
  // Closing the picker unmounts it: the pending change is finished then, not lost.
  React.useEffect(() => flush, [flush])
  const current = hsvToHex(hsv.h, hsv.s, hsv.v)
  // Follow the value from outside, but keep the hue when the colour is the same (a grey has no hue of its own).
  if (seen !== value) {
    setSeen(value)
    if (current !== value.toLowerCase()) setHsv(hexToHsv(value))
  }

  const preview = (hex: string) => {
    onChange(hex)
    if (dragging.current) return
    unsent.current = hex
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(flush, COMMIT_DELAY_MS)
  }
  const apply = (next: HsvColor) => {
    setHsv(next)
    setHexDraft(null)
    preview(hsvToHex(next.h, next.s, next.v))
  }
  const finishDrag = () => {
    dragging.current = false
    unsent.current = null
    window.clearTimeout(timer.current)
    onChangeEnd(current)
  }

  const plane = useDrag(event => {
    const bounds = event.currentTarget.getBoundingClientRect()
    if (!bounds.width || !bounds.height) return
    dragging.current = true
    apply({
      ...hsv,
      s: clamp((event.clientX - bounds.left) / bounds.width),
      v: 1 - clamp((event.clientY - bounds.top) / bounds.height),
    })
  }, finishDrag)
  const hue = useDrag(event => {
    const bounds = event.currentTarget.getBoundingClientRect()
    if (!bounds.width) return
    dragging.current = true
    apply({ ...hsv, h: clamp((event.clientX - bounds.left) / bounds.width) * 360 })
  }, finishDrag)

  const onHueKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      apply({ ...hsv, h: event.key === 'Home' ? 0 : 359 })
      return
    }
    const direction =
      event.key === 'ArrowRight' || event.key === 'ArrowUp'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowDown'
          ? -1
          : 0
    if (direction === 0) return
    event.preventDefault()
    apply({ ...hsv, h: (hsv.h + direction * (event.shiftKey ? 10 : 1) + 360) % 360 })
  }

  return (
    <div
      data-slot="color-picker"
      className={cn('flex w-56 flex-col gap-3', className)}
      onBlur={event => {
        onBlur?.(event)
        // Focus moving between the picker's own controls is not leaving it.
        if (!event.currentTarget.contains(event.relatedTarget)) flush()
      }}
      {...props}
    >
      <div
        role="group"
        aria-label={`${label} saturation and brightness`}
        className="has-[:focus-visible]:ring-ring relative h-32 cursor-crosshair touch-none overflow-hidden rounded-lg bg-[linear-gradient(to_top,#000,transparent),linear-gradient(to_right,#fff,transparent)] has-[:focus-visible]:ring-2"
        style={{ backgroundColor: `hsl(${hsv.h} 100% 50%)` }}
        {...plane}
      >
        {(
          [
            ['s', 'Saturation'],
            ['v', 'Brightness'],
          ] as const
        ).map(([axis, name]) => (
          <input
            key={axis}
            type="range"
            min={0}
            max={100}
            step="any"
            value={hsv[axis] * 100}
            aria-label={`${label} ${name.toLowerCase()}`}
            aria-valuetext={`${name} ${Math.round(hsv[axis] * 100)}%`}
            className="sr-only"
            onChange={event => apply({ ...hsv, [axis]: event.currentTarget.valueAsNumber / 100 })}
          />
        ))}
        <span
          aria-hidden
          className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgb(0_0_0/0.4)]"
          style={{
            left: `calc(${hsv.s} * (100% - 0.75rem) + 0.375rem)`,
            top: `calc(${1 - hsv.v} * (100% - 0.75rem) + 0.375rem)`,
          }}
        />
      </div>
      <div
        role="slider"
        tabIndex={0}
        aria-label={`${label} hue`}
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={Math.round(hsv.h)}
        className="focus-visible:ring-ring relative flex h-5 cursor-pointer touch-none items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
        onKeyDown={onHueKey}
        {...hue}
      >
        <span
          aria-hidden
          className="h-2.5 w-full rounded-full bg-[linear-gradient(to_right,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)] shadow-[inset_0_0_0_1px_rgb(0_0_0/0.12)]"
        />
        <span
          aria-hidden
          className="pointer-events-none absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgb(0_0_0/0.4)]"
          style={{ left: `calc(${hsv.h / 360} * (100% - 1rem) + 0.5rem)`, backgroundColor: `hsl(${hsv.h} 100% 50%)` }}
        />
      </div>
      <Input
        aria-label={`${label} hex value`}
        spellCheck={false}
        value={hexDraft ?? current}
        size="sm"
        className="font-mono"
        onChange={event => {
          const typed = event.currentTarget.value
          setHexDraft(typed)
          if (!isHexColor(typed)) return
          setHsv(hexToHsv(typed))
          preview(typed.toLowerCase())
        }}
        onBlur={() => setHexDraft(null)}
      />
    </div>
  )
}

export { ColorPicker }
