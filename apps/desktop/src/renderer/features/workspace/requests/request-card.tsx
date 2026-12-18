import type { AgentRequest, AgentRequestDecision } from '@watchtower/shared/schemas/execution'
import { CircleAlert } from 'lucide-react'
import { type ComponentProps, type ReactNode, useMemo } from 'react'

import { cn } from '@/renderer/platform/lib/utils'

import { RequestCardContext, useRequestCard } from './request-card-context.js'
import { requestLabel, type ResponseDeliveryState } from './request-controls.js'

/**
 * One answerable request in the approvals drawer. The root owns the request, its queue position and its delivery
 * state; `RequestCardHeader`, `RequestCardBody`, `RequestCardActions` and `RequestCardIdentity` read them, and
 * custom parts read them through `useRequestCard`.
 */
function RequestCard({
  request,
  runId,
  waitingCount,
  delivery,
  onRespond,
  className,
  ...props
}: Omit<ComponentProps<'article'>, 'aria-label'> & {
  readonly request: AgentRequest
  readonly runId: string
  readonly waitingCount: number
  readonly delivery: ResponseDeliveryState | null
  readonly onRespond: (decision: AgentRequestDecision) => void
}) {
  const value = useMemo(
    () => ({ request, runId, waitingCount, delivery, disabled: delivery !== null, onRespond }),
    [request, runId, waitingCount, delivery, onRespond],
  )
  return (
    <RequestCardContext value={value}>
      <article
        data-slot="request-card"
        data-kind={request.kind}
        aria-label={request.kind === 'approval' ? 'Approval request' : 'Question'}
        className={cn('space-y-3', className)}
        {...props}
      />
    </RequestCardContext>
  )
}

/** The request's label with its queue and delivery status; `children` sit at the trailing edge. */
function RequestCardHeader({ icon, children }: { readonly icon: ReactNode; readonly children?: ReactNode }) {
  const { request, waitingCount, delivery } = useRequestCard()
  return (
    <header data-slot="request-card-header" className="flex min-w-0 items-center gap-2">
      <span className="text-warning shrink-0">{icon}</span>
      <h2 className="min-w-0 truncate text-xs font-semibold">{requestLabel(request)}</h2>
      <span className="ml-auto flex shrink-0 items-center gap-2">
        {waitingCount > 0 && (
          <span className="text-muted-foreground text-[10px]" role="status">
            +{waitingCount} waiting
          </span>
        )}
        {delivery && <DeliveryStatus state={delivery} />}
        {children}
      </span>
    </header>
  )
}

function RequestCardBody(props: ComponentProps<'div'>) {
  return <div data-slot="request-card-body" {...props} />
}

function RequestCardActions({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="request-card-actions"
      className={cn('flex flex-wrap items-center justify-end gap-2', className)}
      {...props}
    />
  )
}

/** The Run and generation the request belongs to, folded away for support. */
function RequestCardIdentity() {
  const { request, runId } = useRequestCard()
  return (
    <details data-slot="request-card-identity" className="text-muted-foreground text-[10px]">
      <summary className="focus-visible:ring-ring w-fit cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:outline-none">
        Request identity
      </summary>
      <p className="mt-1 break-all">
        Run {runId} · generation {request.generation}
      </p>
    </details>
  )
}

const DELIVERY_LABELS: Record<ResponseDeliveryState, string> = {
  pending: 'Sending response…',
  accepted: 'Response accepted',
  failed: 'Response failed',
  uncertain: 'Response delivery uncertain',
}

function DeliveryStatus({ state }: { readonly state: ResponseDeliveryState }) {
  const failed = state === 'failed' || state === 'uncertain'
  return (
    <span
      data-slot="delivery-status"
      data-state={state}
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px]',
        failed ? 'text-destructive' : 'text-muted-foreground',
      )}
      role="status"
    >
      {failed && <CircleAlert className="size-3" />}
      {DELIVERY_LABELS[state]}
    </span>
  )
}

export { DeliveryStatus, RequestCard, RequestCardActions, RequestCardBody, RequestCardHeader, RequestCardIdentity }
