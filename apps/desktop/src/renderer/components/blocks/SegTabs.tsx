import { Tabs, TabsList, TabsTrigger } from '@/renderer/components/ui/tabs'
import { cn } from '@/renderer/platform/lib/utils'

export type SegOption = { value: string; label: string }

/** Arrow keys only move focus; Enter or Space selects. */
export function SegTabs({
  options,
  value,
  onChange,
  className,
  'aria-label': ariaLabel,
}: {
  options: ReadonlyArray<SegOption>
  value: string
  onChange: (value: string) => void
  className?: string
  'aria-label'?: string
}) {
  return (
    <Tabs
      value={value}
      onValueChange={next => {
        const option = options.find(candidate => candidate.value === next)
        if (option) onChange(option.value)
      }}
      className={cn('inline-flex', className)}
    >
      <TabsList variant="segmented" aria-label={ariaLabel}>
        {options.map(option => (
          <TabsTrigger key={option.value} value={option.value}>
            {option.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  )
}
