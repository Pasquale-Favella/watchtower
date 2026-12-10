import { cva, type VariantProps } from 'class-variance-authority'
import type * as React from 'react'

import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/renderer/components/ui/card'
import { cn } from '@/renderer/platform/lib/utils'

/**
 * A section card (`.phead` strip + `.pbody`) mapped onto the shadcn `Card` parts with theme tokens. Compose it
 * from `PanelHeader` (holding `PanelTitle` and an optional `PanelAction`) and `PanelContent`; leave the header out
 * for a body-only card.
 */
function Panel({ className, ...props }: React.ComponentProps<typeof Card>) {
  return (
    <Card
      data-slot="panel"
      className={cn(
        'border-border bg-card gap-0 overflow-hidden rounded-lg shadow-[var(--card-shadow)] ring-0 [--card-spacing:0px]',
        className,
      )}
      {...props}
    />
  )
}

function PanelHeader({ className, ...props }: React.ComponentProps<typeof CardHeader>) {
  return (
    <CardHeader
      data-slot="panel-header"
      className={cn('border-border flex flex-row items-center justify-between gap-2 border-b px-3.5 py-2', className)}
      {...props}
    />
  )
}

function PanelTitle({ className, ...props }: React.ComponentProps<typeof CardTitle>) {
  return (
    <CardTitle
      data-slot="panel-title"
      className={cn('text-subhead font-subhead text-foreground', className)}
      {...props}
    />
  )
}

const panelActionVariants = cva('text-meta self-center', {
  variants: {
    variant: {
      /** A muted caption ("Sorted by cost"). */
      meta: '',
      /** An accent action link ("See all ›"). */
      link: 'text-primary font-medium',
    },
  },
  defaultVariants: { variant: 'meta' },
})

/** The header's trailing slot: a caption, or a link-styled action with `variant="link"`. */
function PanelAction({
  className,
  variant = 'meta',
  ...props
}: React.ComponentProps<typeof CardAction> & VariantProps<typeof panelActionVariants>) {
  return (
    <CardAction
      data-slot="panel-action"
      data-variant={variant}
      className={cn(panelActionVariants({ variant }), className)}
      {...props}
    />
  )
}

function PanelContent({ className, ...props }: React.ComponentProps<typeof CardContent>) {
  return <CardContent data-slot="panel-content" className={cn('px-3.5 py-3', className)} {...props} />
}

/** Stat — a KPI cell mapped onto a padded Card. */
function Stat({
  label,
  value,
  sub,
  accent,
}: {
  label: React.ReactNode
  value: React.ReactNode
  sub?: React.ReactNode
  accent?: boolean
}) {
  return (
    <div
      data-slot="stat"
      className={cn('flex flex-col justify-center gap-1 px-3 py-2', accent && 'shadow-[inset_0_2px_0_var(--primary)]')}
    >
      <span className={cn('text-label font-medium', accent && 'text-primary')}>{label}</span>
      <strong
        className={cn(
          'text-kpi truncate font-mono leading-tight font-semibold tabular-nums',
          accent ? 'text-primary' : 'text-foreground',
        )}
      >
        {value}
      </strong>
      {sub ? <small className="text-muted-foreground truncate text-[9.5px]">{sub}</small> : null}
    </div>
  )
}

export { Panel, PanelAction, PanelContent, PanelHeader, PanelTitle, Stat }
