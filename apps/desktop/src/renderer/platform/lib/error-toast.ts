import { useEffect, useEffectEvent, useRef } from 'react'
import { toast } from 'sonner'

export interface ErrorToastAction {
  readonly label: string
  readonly onClick: () => void
}

/**
 * Raises one error toast for a failed user action. The stable `id` makes a repeat of the same failure update the
 * visible toast in place instead of stacking duplicates. An error stays until the user closes it or a retry replaces
 * or dismisses it: a failure is never timed out before it could be read.
 */
export function showErrorToast(
  id: string,
  title: string,
  description?: string | null,
  action?: ErrorToastAction | undefined,
): void {
  toast.error(title, {
    id,
    duration: Number.POSITIVE_INFINITY,
    ...(description ? { description } : {}),
    ...(action ? { action: { label: action.label, onClick: action.onClick } } : {}),
  })
}

/**
 * Reports a finished command at the place it was run: a failure raises the error toast under `id`, a success closes a
 * failure an earlier attempt left there. Use it instead of mirroring a command's stored error, which would be raised
 * again by every view that mounts over it.
 */
/** Runs a command and reports it with `reportCommandResult`; a rejection (the command was interrupted) is a failure. */
export async function reportCommand(
  id: string,
  title: string,
  command: Promise<{ readonly ok: boolean; readonly message?: string | undefined }>,
): Promise<boolean> {
  let result: { readonly ok: boolean; readonly message?: string | undefined }
  try {
    result = await command
  } catch {
    result = { ok: false, message: 'The change could not be saved.' }
  }
  return reportCommandResult(id, title, result)
}

export function reportCommandResult(
  id: string,
  title: string,
  result: { readonly ok: boolean; readonly message?: string | undefined },
): boolean {
  if (result.ok) dismissErrorToast(id)
  else showErrorToast(id, title, result.message)
  return result.ok
}

/** Closes the error toast raised under `id`, if it is still up (a retry that is under way supersedes it). */
export function dismissErrorToast(id: string): void {
  toast.dismiss(id)
}

/**
 * Mirrors an error held in component state into a toast: it appears when `error` becomes a message and is dismissed
 * when it clears. The action callback is read at click time, so a changing closure does not re-raise the toast.
 */
export function useErrorToast(
  id: string,
  title: string,
  error: string | null | undefined,
  action?: ErrorToastAction | undefined,
): void {
  const runAction = useEffectEvent(() => action?.onClick())
  const shown = useRef(false)
  const actionLabel = action?.label
  // Keeps the toast in step with the error: shown (or updated in place under the same id) while there is one,
  // dismissed once it clears. No cleanup between updates: a dismiss followed by a re-show would close the new toast.
  useEffect(() => {
    if (error) {
      shown.current = true
      showErrorToast(
        id,
        title,
        error,
        actionLabel === undefined ? undefined : { label: actionLabel, onClick: () => runAction() },
      )
    } else if (shown.current) {
      shown.current = false
      toast.dismiss(id)
    }
  }, [id, title, error, actionLabel])
  // A toast must not outlive the view whose callback it carries.
  useEffect(
    () => () => {
      if (shown.current) {
        shown.current = false
        toast.dismiss(id)
      }
    },
    [id],
  )
}
