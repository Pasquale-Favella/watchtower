import { CircleCheck, Download, Loader2, TriangleAlert, X } from 'lucide-react'
import { useEffect, useRef } from 'react'

import { Button } from '@/renderer/components/ui/button'
import type { HarnessPillTone } from '@/renderer/features/updates/harness-update-pill'
import { isRunPendingRestart, restartNoticeText } from '@/renderer/features/updates/update-everything'
import { useHarnessUpdatePillStore, useUpdateRestartStore } from '@/renderer/features/updates/use-updates-store'
import { useTick } from '@/renderer/shared/hooks/use-tick'
import { cn } from '@/renderer/shared/lib/utils'

const TONE_STYLES: Record<HarnessPillTone, string> = {
  loading: 'bg-sidebar-accent text-sidebar-accent-foreground',
  success: 'bg-sidebar-accent text-sidebar-accent-foreground',
  warning: 'bg-warning/12 text-warning',
  error: 'bg-destructive/12 text-destructive',
}

function ToneIcon({ tone }: { readonly tone: HarnessPillTone }): React.JSX.Element {
  if (tone === 'loading') return <Loader2 className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
  if (tone === 'success') return <CircleCheck className="size-3.5 shrink-0" />
  if (tone === 'error') return <TriangleAlert className="size-3.5 shrink-0" />
  return <Download className="size-3.5 shrink-0" />
}

/** Transient pill above the footer buttons: Harness update progress, then success or failure (SidebarProviderUpdatePill). */
export function HarnessUpdatePill(): React.JSX.Element | null {
  const { view, dismiss, openProviders } = useHarnessUpdatePillStore()
  const key = view?.key ?? null
  // The dismiss timer belongs to one pill (its key). The view object and its keys are rebuilt on unrelated row
  // changes, which must not restart the countdown, so the timer reads the latest of them through a ref.
  const latest = useRef({ dismissAfterMs: view?.dismissAfterMs ?? null, dismissKeys: view?.dismissKeys, dismiss })
  useEffect(() => {
    latest.current = { dismissAfterMs: view?.dismissAfterMs ?? null, dismissKeys: view?.dismissKeys, dismiss }
  })

  useEffect(() => {
    if (key === null) return
    const { dismissAfterMs } = latest.current
    if (dismissAfterMs === null) return
    const timer = window.setTimeout(() => latest.current.dismiss(latest.current.dismissKeys ?? []), dismissAfterMs)
    return () => window.clearTimeout(timer)
  }, [key])

  if (!view) return null
  return (
    <div
      role={view.tone === 'error' ? 'alert' : 'status'}
      data-testid="harness-update-pill"
      data-tone={view.tone}
      className={cn(
        'animate-in fade-in-0 slide-in-from-bottom-1 flex min-h-7 w-full items-center overflow-hidden rounded-lg text-xs leading-4 font-medium duration-150 group-data-[collapsible=icon]:hidden',
        TONE_STYLES[view.tone],
      )}
    >
      <button
        type="button"
        aria-label={`${view.title}. ${view.description}`}
        title={view.description}
        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset"
        onClick={() => openProviders(view.kind)}
      >
        <ToneIcon tone={view.tone} />
        <span className="min-w-0 wrap-break-word">{view.title}</span>
      </button>
      {view.dismissible && (
        <button
          type="button"
          aria-label="Dismiss update notice"
          className="mr-1 flex size-5 shrink-0 items-center justify-center rounded-md opacity-70 outline-none hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset"
          onClick={() => dismiss(view.dismissKeys)}
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  )
}

/** Countdown shown after "Update everything" downloaded the app update: restart now, or postpone. */
export function UpdateRestartNotice(): React.JSX.Element | null {
  const { run, restartNow, postponeRestart, dismissRunNotice } = useUpdateRestartStore()
  const pending = isRunPendingRestart(run)
  const counting = run?.phase === 'countdown'
  const now = useTick(500, counting)
  if (!run || !pending) return null
  return (
    <div
      role="status"
      data-testid="update-restart-notice"
      className="bg-sidebar-accent text-sidebar-accent-foreground flex w-full flex-col gap-1.5 rounded-lg p-2 text-xs leading-4 group-data-[collapsible=icon]:hidden"
    >
      <span className="font-medium">{restartNoticeText(run, now)}</span>
      <span className="flex gap-1.5">
        <Button type="button" size="xs" onClick={restartNow}>
          Restart now
        </Button>
        <Button type="button" size="xs" variant="outline" onClick={counting ? postponeRestart : dismissRunNotice}>
          {counting ? 'Later' : 'Dismiss'}
        </Button>
      </span>
    </div>
  )
}
