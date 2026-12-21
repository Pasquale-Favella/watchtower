import type { HarnessKind } from '@watchtower/shared/schemas/harness-settings'
import { useEffect, useEffectEvent, useRef } from 'react'
import { type ExternalToast, toast } from 'sonner'

import type { HarnessPillTone } from '@/renderer/features/updates/harness-update-pill'
import { restartNoticeText } from '@/renderer/features/updates/update-everything'
import { useHarnessUpdatePillStore, useUpdateRestartStore } from '@/renderer/features/updates/use-updates-store'
import { useTick } from '@/renderer/platform/hooks/use-tick'

/** One toast slot each, so progress, then the result, update the same toast in place. */
export const HARNESS_UPDATE_TOAST_ID = 'harness-update-status'
export const UPDATE_RESTART_TOAST_ID = 'update-restart'

const SHOW_BY_TONE: Record<HarnessPillTone, (title: string, options: ExternalToast) => string | number> = {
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
  const { view, dismiss, openProviders } = useHarnessUpdatePillStore()
  const active = useRef(true)
  const key = view?.key ?? null
  const title = view?.title ?? null
  const description = view?.description ?? null
  const readView = useEffectEvent(() => view)
  const markSeen = useEffectEvent((shownKey: string, keys: readonly string[]) => {
    if (active.current && view?.key === shownKey) dismiss(keys)
  })
  const open = useEffectEvent((kind: HarnessKind) => openProviders(kind))

  useEffect(() => {
    const current = readView()
    if (current === null) {
      toast.dismiss(HARNESS_UPDATE_TOAST_ID)
      return
    }
    const { key: shownKey, dismissKeys, kind } = current
    const loading = current.tone === 'loading'
    SHOW_BY_TONE[current.tone](current.title, {
      id: HARNESS_UPDATE_TOAST_ID,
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
    active.current = true
    return () => {
      active.current = false
      toast.dismiss(HARNESS_UPDATE_TOAST_ID)
    }
  }, [])
}

/**
 * Raises the restart countdown after "Update everything" downloaded the app update as a toast: Restart now, or
 * Later (also closing the toast), which postpones the restart. A postponed restart is left to the sidebar Update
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
