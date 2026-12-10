import { CheckIcon } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'

import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/renderer/components/ui/dialog'
import { cn } from '@/renderer/platform/lib/utils'

/** A dialog sized for a multi-step flow: header and footer stay put while the panel scrolls. */
function WizardPopup({
  className,
  size = 'default',
  ...props
}: ComponentProps<typeof DialogContent> & { readonly size?: 'default' | 'wide' }) {
  return (
    <DialogContent
      data-slot="wizard-popup"
      className={cn(
        'max-h-[calc(100vh-4rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden',
        size === 'wide' ? 'sm:max-w-2xl' : 'sm:max-w-lg',
        className,
      )}
      {...props}
    />
  )
}

function WizardHeader({
  title,
  description,
  children,
}: {
  readonly title: ReactNode
  readonly description?: ReactNode
  readonly children?: ReactNode
}) {
  return (
    <DialogHeader data-slot="wizard-header">
      <DialogTitle>{title}</DialogTitle>
      {description ? <DialogDescription>{description}</DialogDescription> : null}
      {children}
    </DialogHeader>
  )
}

function WizardPanel({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="wizard-panel"
      className={cn(
        'bg-muted/30 ring-foreground/5 -mx-4 min-h-0 space-y-4 overflow-y-auto px-4 py-4 ring-1',
        className,
      )}
      {...props}
    />
  )
}

function WizardFooter({ className, ...props }: ComponentProps<typeof DialogFooter>) {
  return <DialogFooter data-slot="wizard-footer" className={className} {...props} />
}

/**
 * The step indicator. Without `onStepChange` it is a plain list; with it, every step is a button, so a step the
 * caller blocks stays reachable by keyboard and explains why.
 */
function WizardSteps({
  steps,
  currentStep,
  summaries,
  isStepDisabled,
  onStepChange,
  label = 'Setup progress',
}: {
  readonly steps: readonly string[]
  readonly currentStep: number
  /** A short description of the choice made on each step, spoken for the steps already passed. */
  readonly summaries?: ReadonlyArray<string | null>
  readonly isStepDisabled?: (step: number) => boolean
  readonly onStepChange?: (step: number) => void
  readonly label?: string
}) {
  return (
    <ol
      data-slot="wizard-steps"
      aria-label={label}
      className="bg-background ring-foreground/10 grid auto-cols-fr grid-flow-col gap-1 rounded-xl p-1 ring-1"
    >
      {steps.map((step, index) => {
        const summary = index < currentStep ? summaries?.[index] : null
        const name = `${step}, step ${index + 1} of ${steps.length}${summary ? `, ${summary}` : ''}`
        const content = (
          <>
            <span
              aria-hidden
              className={cn(
                'grid size-5 shrink-0 place-items-center rounded-full text-xs font-medium ring-1',
                index < currentStep
                  ? 'bg-primary text-primary-foreground ring-primary'
                  : index === currentStep
                    ? 'bg-primary/10 text-primary ring-primary/30'
                    : 'bg-card text-muted-foreground ring-foreground/10',
              )}
            >
              {index < currentStep ? <CheckIcon className="size-3.5" /> : index + 1}
            </span>
            <span
              className={cn(
                'min-w-0 truncate text-sm font-medium max-sm:hidden',
                index === currentStep ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              {step}
            </span>
          </>
        )
        const itemClass = cn(
          'focus-visible:ring-ring flex w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset max-sm:justify-center max-sm:px-2',
          index === currentStep && 'bg-card text-foreground ring-foreground/10 shadow-xs ring-1 ring-inset',
        )
        return (
          <li key={step} className="min-w-0">
            {onStepChange ? (
              <button
                type="button"
                aria-label={name}
                aria-current={index === currentStep ? 'step' : undefined}
                disabled={isStepDisabled?.(index) ?? false}
                className={cn(
                  itemClass,
                  'hover:bg-card cursor-pointer disabled:cursor-default disabled:hover:bg-transparent',
                )}
                onClick={() => onStepChange(index)}
              >
                {content}
              </button>
            ) : (
              <div aria-current={index === currentStep ? 'step' : undefined} className={itemClass}>
                <span className="sr-only">{name}</span>
                <span aria-hidden className="contents">
                  {content}
                </span>
              </div>
            )}
          </li>
        )
      })}
    </ol>
  )
}

export { WizardFooter, WizardHeader, WizardPanel, WizardPopup, WizardSteps }
