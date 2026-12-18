import { useEffect, useEffectEvent } from 'react'

interface AutoDismissView {
  readonly key: string
  readonly dismissAfterMs: number | null
  readonly dismissKeys: ReadonlyArray<string> | undefined
}

/**
 * Dismisses the pill after its `dismissAfterMs`. The countdown belongs to one pill (its key): the view object and its
 * keys are rebuilt on unrelated row changes, which must not restart it, so the timer reads the latest view and
 * `dismiss` through Effect Events.
 */
export function useHarnessPillAutoDismiss(
  view: AutoDismissView | null,
  dismiss: (keys: ReadonlyArray<string>) => void,
): void {
  const key = view?.key ?? null
  const readDelay = useEffectEvent(() => view?.dismissAfterMs ?? null)
  const dismissLatest = useEffectEvent(() => dismiss(view?.dismissKeys ?? []))
  useEffect(() => {
    if (key === null) return
    const dismissAfterMs = readDelay()
    if (dismissAfterMs === null) return
    const timer = window.setTimeout(() => dismissLatest(), dismissAfterMs)
    return () => window.clearTimeout(timer)
  }, [key])
}
