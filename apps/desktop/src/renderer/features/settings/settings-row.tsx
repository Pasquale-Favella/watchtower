import { cva, type VariantProps } from 'class-variance-authority'
import { RotateCcw } from 'lucide-react'
import type * as React from 'react'

import { Button } from '@/renderer/components/ui/button'
import { Field, FieldContent, FieldDescription, FieldLabel } from '@/renderer/components/ui/field'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { cn } from '@/renderer/platform/lib/utils'

function SettingsSection({
  title,
  action,
  className,
  children,
}: {
  readonly title: string
  readonly action?: React.ReactNode
  readonly className?: string
  readonly children: React.ReactNode
}) {
  return (
    <section data-slot="settings-section" className={cn('flex flex-col gap-2', className)} aria-label={title}>
      <div data-slot="settings-section-header" className="flex min-h-6 items-center justify-between gap-2">
        <h3 className="text-muted-foreground text-[10.5px] font-semibold tracking-[0.05em] uppercase">{title}</h3>
        {action}
      </div>
      <div
        data-slot="settings-section-content"
        className="border-border divide-border flex flex-col divide-y rounded-lg border"
      >
        {children}
      </div>
    </section>
  )
}

const settingsRowVariants = cva('group/settings-row flex px-3 py-2.5', {
  variants: {
    layout: {
      inline: 'items-start justify-between gap-4',
      /** For wide inputs. */
      stacked: 'gap-3',
    },
  },
  defaultVariants: { layout: 'inline' },
})

/** A stacked row puts its content and reset button in a `SettingsRowHeader` above the control. */
function SettingsRow({
  className,
  layout = 'inline',
  ...props
}: Omit<React.ComponentProps<typeof Field>, 'orientation'> & VariantProps<typeof settingsRowVariants>) {
  return (
    <Field
      data-slot="settings-row"
      data-layout={layout}
      orientation={layout === 'stacked' ? 'vertical' : 'horizontal'}
      className={cn(settingsRowVariants({ layout }), className)}
      {...props}
    />
  )
}

function SettingsRowHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="settings-row-header"
      className={cn('flex items-start justify-between gap-2', className)}
      {...props}
    />
  )
}

function SettingsRowContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <FieldContent data-slot="settings-row-content" className={cn('min-w-0', className)} {...props} />
}

/** `htmlFor` names the control's id. */
function SettingsRowLabel({ className, ...props }: React.ComponentProps<'label'>) {
  return (
    <FieldLabel
      data-slot="settings-row-label"
      className={cn('text-foreground block text-[12.5px] leading-normal font-medium select-auto', className)}
      {...props}
    />
  )
}

function SettingsRowDescription({ className, ...props }: React.ComponentProps<'p'>) {
  return <FieldDescription data-slot="settings-row-description" className={cn('text-[11px]', className)} {...props} />
}

function SettingsRowControl({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="settings-row-control"
      className={cn(
        'flex items-center gap-1.5 group-data-[layout=inline]/settings-row:shrink-0 group-data-[layout=stacked]/settings-row:w-full',
        className,
      )}
      {...props}
    />
  )
}

/** `label` is the accessible name, e.g. "Reset display name". */
function SettingsRowReset({ label, onReset }: { readonly label: string; readonly onReset: () => void }) {
  return (
    <TextTooltip
      label="Reset to default"
      trigger={
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          data-slot="settings-row-reset"
          onClick={onReset}
        >
          <RotateCcw />
        </Button>
      }
    />
  )
}

export {
  SettingsRow,
  SettingsRowContent,
  SettingsRowControl,
  SettingsRowDescription,
  SettingsRowHeader,
  SettingsRowLabel,
  SettingsRowReset,
  SettingsSection,
}
