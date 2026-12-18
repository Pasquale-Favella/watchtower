import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@base-ui/react/radio-group'
import { Check } from 'lucide-react'

import { type Accent, ACCENT_OPTIONS, accentOption } from '@/renderer/platform/lib/appearance'
import type { Theme } from '@/renderer/platform/lib/shell'
import { cn } from '@/renderer/platform/lib/utils'

/** Fixed palettes so a thumbnail shows its own mode whatever the app is rendering. Mirrors `assets/main.css`. */
const THUMBNAIL_PALETTES = {
  light: { background: '#f5f6f8', card: '#ffffff', border: '#e6e8ec', muted: '#e9ebef', ink: '#c3c8d1' },
  dark: { background: '#0e1013', card: '#16181d', border: '#282c33', muted: '#20242b', ink: '#3b414b' },
} as const

const THUMBNAIL_BARS = [
  { id: 'mon', height: 38 },
  { id: 'tue', height: 62 },
  { id: 'wed', height: 47 },
  { id: 'thu', height: 80 },
  { id: 'fri', height: 55 },
  { id: 'sat', height: 92, tinted: true },
  { id: 'sun', height: 70 },
] as const

const THEME_OPTIONS: ReadonlyArray<{ readonly value: Theme; readonly label: string }> = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

/** A miniature Watchtower window (sidebar, KPI tiles, a bar chart) drawn in one mode and accent. */
function ThemeThumbnailLayer({
  mode,
  accent,
  className,
}: {
  readonly mode: 'light' | 'dark'
  readonly accent: Accent
  readonly className?: string
}): React.JSX.Element {
  const palette = THUMBNAIL_PALETTES[mode]
  const tint = accentOption(accent)[mode]
  return (
    <div className={cn('absolute inset-0 flex', className)} style={{ background: palette.background }}>
      <div
        className="flex w-[26%] flex-col gap-[7%] border-r p-[6%]"
        style={{ background: palette.card, borderColor: palette.border }}
      >
        <span className="aspect-square w-[34%] rounded-[3px]" style={{ background: tint }} />
        <span className="h-[5%] w-[80%] rounded-full" style={{ background: tint, opacity: 0.55 }} />
        <span className="h-[5%] w-[65%] rounded-full" style={{ background: palette.ink }} />
        <span className="h-[5%] w-[72%] rounded-full" style={{ background: palette.ink }} />
        <span className="h-[5%] w-[55%] rounded-full" style={{ background: palette.ink }} />
      </div>
      <div className="flex flex-1 flex-col gap-[6%] p-[6%]">
        <span className="h-[6%] w-[45%] rounded-full" style={{ background: palette.ink }} />
        <div className="flex h-[22%] gap-[5%]">
          {[0, 1, 2].map(tile => (
            <span
              key={tile}
              className="flex-1 rounded-[3px] border"
              style={{ background: palette.card, borderColor: palette.border }}
            />
          ))}
        </div>
        <div
          className="flex flex-1 items-end gap-[5%] rounded-[3px] border px-[6%] pt-[6%] pb-[4%]"
          style={{ background: palette.card, borderColor: palette.border }}
        >
          {THUMBNAIL_BARS.map(bar => (
            <span
              key={bar.id}
              className="flex-1 rounded-t-[2px]"
              style={{ height: `${bar.height}%`, background: 'tinted' in bar ? tint : palette.muted }}
            />
          ))}
        </div>
      </div>
    </div>
  )
}

function ThemeThumbnail({ theme, accent }: { readonly theme: Theme; readonly accent: Accent }): React.JSX.Element {
  return (
    <span className="relative block aspect-[16/11] w-full overflow-hidden rounded-lg">
      {theme === 'dark' ? (
        <ThemeThumbnailLayer mode="dark" accent={accent} />
      ) : (
        <ThemeThumbnailLayer mode="light" accent={accent} />
      )}
      {theme === 'system' && (
        <ThemeThumbnailLayer mode="dark" accent={accent} className="[clip-path:polygon(100%_0,100%_100%,0_100%)]" />
      )}
    </span>
  )
}

/** Theme radio cards: each option previews the app in that mode; System splits light and dark on the diagonal. */
export function ThemePicker({
  value,
  accent,
  onChange,
}: {
  readonly value: Theme
  readonly accent: Accent
  readonly onChange: (theme: Theme) => void
}): React.JSX.Element {
  return (
    <RadioGroup
      aria-label="Theme"
      value={value}
      onValueChange={next => {
        const option = THEME_OPTIONS.find(candidate => candidate.value === next)
        if (option) onChange(option.value)
      }}
      className="grid grid-cols-3 gap-3"
    >
      {THEME_OPTIONS.map(option => (
        <Radio.Root
          key={option.value}
          value={option.value}
          className="group/theme flex flex-col items-center gap-1.5 rounded-lg outline-none"
        >
          <span className="ring-border group-focus-visible/theme:ring-ring/50 group-data-checked/theme:ring-foreground relative w-full rounded-lg ring-1 transition-shadow group-hover/theme:ring-2 group-focus-visible/theme:ring-3 group-data-checked/theme:ring-2">
            <ThemeThumbnail theme={option.value} accent={accent} />
            <Radio.Indicator className="bg-foreground text-background absolute top-1.5 right-1.5 flex size-4 items-center justify-center rounded-full">
              <Check className="size-2.5" strokeWidth={3} />
            </Radio.Indicator>
          </span>
          <span className="text-muted-foreground group-data-checked/theme:text-foreground text-[11.5px] group-data-checked/theme:font-medium">
            {option.label}
          </span>
        </Radio.Root>
      ))}
    </RadioGroup>
  )
}

/** Accent colour swatches, drawn in the mode the app is rendering now. */
export function AccentPicker({
  value,
  dark,
  onChange,
}: {
  readonly value: Accent
  readonly dark: boolean
  readonly onChange: (accent: Accent) => void
}): React.JSX.Element {
  return (
    <RadioGroup
      aria-label="Accent colour"
      value={value}
      onValueChange={next => {
        const option = ACCENT_OPTIONS.find(candidate => candidate.id === next)
        if (option) onChange(option.id)
      }}
      className="flex flex-wrap gap-1.5"
    >
      {ACCENT_OPTIONS.map(option => (
        <Radio.Root
          key={option.id}
          value={option.id}
          aria-label={option.label}
          title={option.label}
          className="group/accent data-checked:border-foreground/80 focus-visible:border-ring flex size-8 items-center justify-center rounded-full border-2 border-transparent transition-transform outline-none active:scale-90"
        >
          <span
            className="flex size-6 items-center justify-center rounded-full"
            style={{ background: dark ? option.dark : option.light }}
          >
            <Radio.Indicator className="flex items-center justify-center text-white">
              <Check className="size-3.5" strokeWidth={3} />
            </Radio.Indicator>
          </span>
        </Radio.Root>
      ))}
    </RadioGroup>
  )
}
