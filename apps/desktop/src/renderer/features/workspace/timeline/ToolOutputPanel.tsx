import { WrapTextIcon } from 'lucide-react'
import { useMemo, useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import type { KeyedItem } from '@/renderer/platform/lib/occurrence-keys'
import { cn } from '@/renderer/platform/lib/utils'

import type { CopySource } from '../delegation/result-copy.js'
import { CopyTextButton } from './MessageActions.js'
import { terminalOutputSpans } from './terminal-output.js'
import { formatToolValue } from './tool-presentation.js'
import { useToolOutputFollow } from './use-tool-output-follow.js'

export function ToolOutputPanel({
  text,
  label,
  terminal = false,
  running = false,
  error = false,
  copySource,
  copyToastId,
}: {
  readonly text: string
  readonly label: string
  readonly terminal?: boolean
  readonly running?: boolean
  readonly error?: boolean
  /** What Copy takes instead of the displayed text, for output that shows only part of the whole. */
  readonly copySource?: CopySource | undefined
  readonly copyToastId?: string | undefined
}): React.JSX.Element {
  const [wrapped, setWrapped] = useState(false)
  const formatted = useMemo(() => (terminal ? text : formatToolValue(text)), [terminal, text])
  const spans = useMemo(() => terminalOutputSpans(formatted), [formatted])
  const copyText = spans.map(span => span.text).join('')
  // Output only grows at its end, so a span's offset in the whole text identifies it across updates.
  const keyedSpans = useMemo(() => {
    const keyed: KeyedItem<(typeof spans)[number]>[] = []
    let offset = 0
    let emptyAtOffset = 0
    for (const span of spans) {
      keyed.push({ key: `${offset}:${emptyAtOffset}`, item: span, index: keyed.length })
      if (span.text.length === 0) emptyAtOffset += 1
      else {
        offset += span.text.length
        emptyAtOffset = 0
      }
    }
    return keyed
  }, [spans])
  const { viewport, onScroll } = useToolOutputFollow(running, formatted, wrapped)

  return (
    <section className="overflow-hidden rounded-md border" aria-label={label}>
      <div className="bg-muted/40 flex min-h-8 items-center gap-2 border-b px-2.5">
        <h4 className={cn('mr-auto text-[11px] font-medium', error && 'text-destructive')}>{label}</h4>
        <TextTooltip
          label="Toggle line wrapping"
          trigger={
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`Wrap ${label.toLowerCase()}`}
              aria-pressed={wrapped}
              onClick={() => setWrapped(current => !current)}
            >
              <WrapTextIcon aria-hidden />
            </Button>
          }
        />
        <CopyTextButton text={copySource ?? copyText} label={`Copy ${label.toLowerCase()}`} toastId={copyToastId} />
      </div>
      <pre
        ref={viewport}
        className={cn(
          'bg-background/60 m-0 max-h-80 overflow-auto p-2.5 font-mono text-xs leading-relaxed',
          wrapped ? 'break-words whitespace-pre-wrap' : 'whitespace-pre',
          error && 'text-destructive',
        )}
        onScroll={onScroll}
        tabIndex={0}
      >
        {keyedSpans.map(({ key, item: span }) => (
          <span key={key} style={span.style}>
            {span.text}
          </span>
        ))}
      </pre>
    </section>
  )
}
