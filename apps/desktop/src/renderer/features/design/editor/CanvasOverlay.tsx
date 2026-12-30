import type { DesignId, DesignPageId } from '@watchtower/shared/schemas/design'

import type { Box } from '../camera.js'
import type { Guide, Handle } from './geometry.js'
import { useOverlay } from './use-editor'

/** One pixel on the display, whatever the zoom. */
const UNIT = 'var(--canvas-unit)'
const pixels = (count: number): string => `calc(${count}px * ${UNIT})`

const placeOf = ({ x, y, width, height }: Box) => ({ left: x, top: y, width, height })

const CURSOR: Readonly<Record<Handle, string>> = {
  nw: 'nwse-resize',
  n: 'ns-resize',
  ne: 'nesw-resize',
  e: 'ew-resize',
  se: 'nwse-resize',
  s: 'ns-resize',
  sw: 'nesw-resize',
  w: 'ew-resize',
}
const along = (handle: Handle, start: string, end: string): string =>
  handle.includes(start) ? '0%' : handle.includes(end) ? '100%' : '50%'

/** The selection, its handles and the guides of a gesture. It lies over the screens and moves with them. */
export function CanvasOverlay({ designId, pageId }: { readonly designId: DesignId; readonly pageId: DesignPageId }) {
  const { boxes, handles, hovered, feedback } = useOverlay(designId, pageId)
  const shown = feedback?.boxes ?? boxes
  const last = shown.at(-1)
  return (
    <div aria-hidden className="contents">
      {hovered && !feedback && <Outline box={hovered} width={1} />}
      {feedback?.into && <Outline box={feedback.into} width={2} />}
      {shown.map((box, index) => (
        // eslint-disable-next-line @eslint-react/no-array-index-key -- Boxes move with every step of a drag and have no other identity.
        <Outline key={index} box={box} width={feedback?.boxes ? 1 : 1.5} />
      ))}
      {!feedback?.boxes && boxes[0] && handles.length > 0 && <Handles box={boxes[0]} handles={handles} />}
      {feedback?.marquee && (
        <div
          className="bg-primary/10 absolute"
          style={{ ...placeOf(feedback.marquee), boxShadow: `0 0 0 ${pixels(1)} var(--primary)` }}
        />
      )}
      {feedback?.drop && <DropLine box={feedback.drop} />}
      {feedback?.guides?.map(guide => (
        <GuideLine key={`${guide.axis}${guide.at}`} guide={guide} />
      ))}
      {feedback?.distances?.map(guide => (
        <GuideLine key={`${guide.axis}${guide.from}`} guide={guide} measured />
      ))}
      {feedback?.path && <PathDraft {...feedback.path} />}
      {feedback?.label && last && (
        <Tag x={last.x + last.width / 2} y={last.y + last.height} below>
          {feedback.label}
        </Tag>
      )}
    </div>
  )
}

function Outline({ box, width }: { readonly box: Box; readonly width: number }) {
  return <div className="absolute" style={{ ...placeOf(box), boxShadow: `0 0 0 ${pixels(width)} var(--primary)` }} />
}

const HANDLE_SIZE = 8

function Handles({ box, handles }: { readonly box: Box; readonly handles: readonly Handle[] }) {
  return (
    <div className="absolute" style={placeOf(box)}>
      {handles.map(handle => (
        <div
          key={handle}
          data-handle={handle}
          className="bg-background border-primary pointer-events-auto absolute rounded-[2px] border-solid"
          style={{
            left: along(handle, 'w', 'e'),
            top: along(handle, 'n', 's'),
            width: pixels(HANDLE_SIZE),
            height: pixels(HANDLE_SIZE),
            borderWidth: pixels(1.5),
            translate: '-50% -50%',
            cursor: CURSOR[handle],
          }}
        />
      ))}
    </div>
  )
}

function DropLine({ box }: { readonly box: Box }) {
  return (
    <div
      className="bg-primary absolute rounded-full"
      style={{
        left: box.x,
        top: box.y,
        width: box.width || pixels(3),
        height: box.height || pixels(3),
        translate: box.width ? '0 -50%' : '-50% 0',
      }}
    />
  )
}

function GuideLine({ guide, measured = false }: { readonly guide: Guide; readonly measured?: boolean }) {
  const { axis, at, from, to } = guide
  return (
    <>
      <div
        className="bg-destructive absolute"
        style={
          axis === 'x'
            ? { left: at, top: from, width: pixels(1), height: to - from, translate: '-50% 0' }
            : { left: from, top: at, width: to - from, height: pixels(1), translate: '0 -50%' }
        }
      />
      {measured && (
        <Tag x={axis === 'x' ? at : (from + to) / 2} y={axis === 'x' ? (from + to) / 2 : at} tone="measure">
          {Math.round(to - from)}
        </Tag>
      )}
    </>
  )
}

function PathDraft({
  d,
  points,
}: {
  readonly d: string
  readonly points: readonly { readonly x: number; readonly y: number }[]
}) {
  return (
    <svg className="absolute top-0 left-0 size-px overflow-visible">
      <path d={d} fill="none" stroke="var(--primary)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      {points.map(({ x, y }) => (
        <circle
          key={`${x} ${y}`}
          cx={x}
          cy={y}
          style={{ r: pixels(4) }}
          fill="var(--background)"
          stroke="var(--primary)"
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  )
}

function Tag({
  x,
  y,
  below = false,
  tone = 'size',
  children,
}: {
  readonly x: number
  readonly y: number
  readonly below?: boolean
  readonly tone?: 'size' | 'measure'
  readonly children: React.ReactNode
}) {
  return (
    <div className="absolute size-0" style={{ left: x, top: y, scale: UNIT }}>
      <div
        className={`absolute rounded px-1.5 py-0.5 text-[11px] leading-4 whitespace-nowrap tabular-nums ${tone === 'size' ? 'bg-primary text-primary-foreground' : 'bg-destructive text-white'}`}
        style={{ translate: below ? '-50% 8px' : '-50% -50%' }}
      >
        {children}
      </div>
    </div>
  )
}
