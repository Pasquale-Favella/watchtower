import type { HarnessKind } from '@watchtower/shared/schemas/harness-settings'
import { useEffect, useEffectEvent, useRef } from 'react'
import { type ExternalToast, toast } from 'sonner'

import type { HarnessUpdateNoticeTone } from '@/renderer/features/updates/harness-update-notice'
import { restartNoticeText } from '@/renderer/features/updates/update-everything'
import { useHarnessUpdateNoticeStore, useUpdateRestartStore } from '@/renderer/features/updates/use-updates-store'
import { useTick } from '@/renderer/platform/hooks/use-tick'

/** The restart countdown's own toaster: one toast, never stacked behind other notices (see renderer-root). */
export const UPDATE_RESTART_TOASTER_ID = 'update-restart'
export const UPDATE_RESTART_TOAST_ID = 'update-restart-countdown'

/**
 * The Harness notice's toast id. Progress and the result that follows share one id, so the toast changes in place; once
 * a result is seen (closed, expired or opened) the next one gets a new id. Sonner removes a closed toast by id after its
 * exit animation, so a next result raised under the same id would be removed with it.
 */
export function harnessUpdateToastId(generation: number): string {
  return `harness-update-status:${generation}`
}

const SHOW_BY_TONE: Record<HarnessUpdateNoticeTone, (title: string, options: ExternalToast) => string | number> = {
  loading: toast.loading,
  success: toast.success,
  warning: toast.warning,
  error: toast.error,
}

/**
 * Raises the Harness update notice as a toast: progress while an update runs, then the newest result. A result the
 * user closes, opens or lets expire is recorded as seen and does not come back. The toast follows the resolved view,
 * and only the toast still showing that view records it: a toast replaced or closed by the view itself does not.
 */
export function useHarnessUpdateToast(): void {
  const { view, dismiss, openProviders } = useHarnessUpdateNoticeStore()
  // Set by the unmount cleanup: the toast it closes there was not seen by the user, so it records nothing.
  const closingOnUnmount = useRef(false)
  // Bumped when a result is seen, so the next result does not reuse the id of a toast still leaving the screen.
  const generation = useRef(0)
  const key = view?.key ?? null
  const title = view?.title ?? null
  const description = view?.description ?? null
  const readView = useEffectEvent(() => view)
  const markSeen = useEffectEvent((shownKey: string, keys: readonly string[]) => {
    if (closingOnUnmount.current || view?.key !== shownKey) return
    generation.current += 1
    dismiss(keys)
  })
  const open = useEffectEvent((kind: HarnessKind) => openProviders(kind))

  useEffect(() => {
    const current = readView()
    const id = harnessUpdateToastId(generation.current)
    if (current === null) {
      toast.dismiss(id)
      return
    }
    const { key: shownKey, dismissKeys, kind } = current
    const loading = current.tone === 'loading'
    SHOW_BY_TONE[current.tone](current.title, {
      id,
      ...(current.description ? { description: current.description } : {}),
      duration: current.dismissAfterMs ?? Number.POSITIVE_INFINITY,
      dismissible: current.dismissible,
      closeButton: current.dismissible,
      action: {
        label: 'Open Providers',
        onClick: event => {
          // Progress stays up until the update finishes; a result goes once its details are open.
          if (loading) event.preventDefault()
          else markSeen(shownKey, dismissKeys)
          open(kind)
        },
      },
      onDismiss: () => markSeen(shownKey, dismissKeys),
      onAutoClose: () => markSeen(shownKey, dismissKeys),
    })
  }, [key, title, description])

  // The toast does not outlive the view that drives it; closing it here records nothing.
  useEffect(() => {
    closingOnUnmount.current = false
    return () => {
      closingOnUnmount.current = true
      toast.dismiss(harnessUpdateToastId(generation.current))
    }
  }, [])
}

/**
 * Raises the restart countdown after "Update everything" downloaded the app update: Restart now, or Later (also closing
 * the toast), which postpones the restart. The restart runs on its own when the countdown ends, so the toast lives on
 * its own toaster where newer notices can never push it out of reach. A postponed restart is left to the sidebar Update
 * button, which offers "Restart to update" until the user takes it.
 */
export function useUpdateRestartToast(): void {
  const { run, restartNow, postponeRestart } = useUpdateRestartStore()
  const counting = run?.phase === 'countdown'
  const now = useTick(500, counting)
  const text = counting && run !== null ? restartNoticeText(run, now) : null
  const restart = useEffectEvent(() => restartNow())
  // Only a countdown that is still running can be postponed: the toast also closes when the countdown ends.
  const postpone = useEffectEvent(() => {
    if (run?.phase === 'countdown') postponeRestart()
  })

  useEffect(() => {
    if (text === null) {
      toast.dismiss(UPDATE_RESTART_TOAST_ID)
      return
    }
    toast.info(text, {
      id: UPDATE_RESTART_TOAST_ID,
      toasterId: UPDATE_RESTART_TOASTER_ID,
      duration: Number.POSITIVE_INFINITY,
      action: {
        label: 'Restart now',
        onClick: event => {
          // The window closes on its own; the countdown stays up until it does.
          event.preventDefault()
          restart()
        },
      },
      cancel: { label: 'Later', onClick: () => postpone() },
      onDismiss: () => postpone(),
    })
  }, [text])

  useEffect(
    () => () => {
      toast.dismiss(UPDATE_RESTART_TOAST_ID)
    },
    [],
  )
}
