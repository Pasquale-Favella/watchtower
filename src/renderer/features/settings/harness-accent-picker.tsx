import { Plus, X } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import { ColorPicker } from '@/renderer/components/ui/color-picker'
import { Popover, PopoverContent, PopoverTrigger } from '@/renderer/components/ui/popover'
import { HARNESS_ACCENT_PRESETS } from '@/renderer/features/harnesses/public'
import { cn } from '@/renderer/platform/lib/utils'

const FALLBACK_COLOR = '#3b82f6'

/**
 * Chooses the accent colour of an instance: presets, a free colour picker and a way back to none. A drag previews
 * the colour and saves once on release. The saved value takes over as soon as it differs from the one the draft was
 * made against.
 */
export function AccentColorPicker({
  name,
  value,
  disabled,
  onCommit,
}: {
  readonly name: string
  readonly value: string | null
  readonly disabled?: boolean
  /** `null` clears the colour. */
  readonly onCommit: (color: string | null) => void
}) {
  const [draft, setDraft] = useState<{ readonly color: string | null; readonly base: string | null } | null>(null)
  if (draft !== null && draft.base !== value) setDraft(null)
  const shown = draft === null ? value : draft.color
  const commit = (color: string | null) => {
    setDraft({ color, base: value })
    onCommit(color)
  }
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            disabled={disabled}
            aria-label={shown ? `Change accent colour for ${name}` : `Add accent colour for ${name}`}
            style={shown ? { backgroundColor: shown } : undefined}
          >
            {shown ? null : <Plus />}
          </Button>
        }
      />
      <PopoverContent align="start" className="w-auto gap-3 p-3">
        <div role="group" aria-label="Accent colour presets" className="flex flex-wrap items-center gap-1.5">
          {HARNESS_ACCENT_PRESETS.map(color => (
            <button
              key={color}
              type="button"
              aria-label={`Accent colour ${color}`}
              aria-pressed={shown?.toLowerCase() === color}
              className={cn(
                'focus-visible:ring-ring/50 size-5 rounded-full border outline-none focus-visible:ring-3',
                shown?.toLowerCase() === color ? 'ring-foreground ring-2 ring-offset-1' : 'border-border',
              )}
              style={{ background: color }}
              onClick={() => commit(color)}
            />
          ))}
        </div>
        <ColorPicker
          label="Accent colour"
          value={shown ?? FALLBACK_COLOR}
          onChange={color => setDraft({ color, base: value })}
          onChangeEnd={commit}
        />
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="w-full justify-start"
          disabled={shown === null}
          onClick={() => commit(null)}
        >
          <X /> Clear colour
        </Button>
      </PopoverContent>
    </Popover>
  )
}
