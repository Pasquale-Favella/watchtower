import type { HarnessKind } from '@watchtower/shared/schemas/harness-settings'
import { useEffect, useEffectEvent, useRef } from 'react'
import { type ExternalToast, toast } from 'sonner'

import type { HarnessUpdateNoticeTone } from '@/renderer/features/updates/harness-update-notice'
import { restartNoticeText } from '@/renderer/features/updates/update-everything'
import { useHarnessUpdateNoticeStore, useUpdateRestartStore } from '@/renderer/features/updates/use-updates-store'
import { useTick } from '@/renderer/platform/hooks/use-tick'

/** Its own toaster, so other notices never stack over it. */
export const UPDATE_RESTART_TOASTER_ID = 'update-restart'
export const UPDATE_RESTART_TOAST_ID = 'update-restart-countdown'

/**
 * Progress and its result share one id, so the toast changes in place. The next one needs a new id: Sonner removes a
 * closed toast by id after its exit animation, and would remove a result raised under the same id.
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
 * A result the user closes, opens or lets expire is recorded as seen. A toast replaced or closed by the view itself is
 * not.
 */
export function useHarnessUpdateToast(): void {
  const { view, dismiss, openProviders } = useHarnessUpdateNoticeStore()
  // Toasts closed by the unmount cleanup were not seen by the user, so they record nothing.
  const closingOnUnmount = useRef(false)
  // Bumped when a result is seen, so the next one does not reuse the id of a toast still leaving.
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

  // Closing the toast here records nothing.
  useEffect(() => {
    closingOnUnmount.current = false
    return () => {
      closingOnUnmount.current = true
      toast.dismiss(harnessUpdateToastId(generation.current))
    }
  }, [])
}

/**
 * The restart runs on its own when the countdown ends, so newer notices must never push this toast out of reach.
 * Closing it postpones the restart.
 */
export function useUpdateRestartToast(): void {
  const { run, restartNow, postponeRestart } = useUpdateRestartStore()
  const counting = run?.phase === 'countdown'
  const now = useTick(500, counting)
  const text = counting && run !== null ? restartNoticeText(run, now) : null
  const restart = useEffectEvent(() => restartNow())
  // The toast also closes when the countdown ends, which is not a postponement.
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
