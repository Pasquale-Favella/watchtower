import { useEffect, useEffectEvent, useRef } from 'react'
import { toast } from 'sonner'

export interface ErrorToastAction {
  readonly label: string
  readonly onClick: () => void
}

/** A repeat under the same `id` updates the toast in place. Errors never time out before they could be read. */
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
 * A success closes the failure an earlier attempt left. Do not mirror a stored error instead: every view that mounts
 * over it would raise it again.
 */
/** A rejection means the command was interrupted, and counts as a failure. */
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

/** For a command that rejects when it fails. Use an id that only the same action on the same target shares. */
export function reportOperation(
  id: string,
  title: string,
  operation: Promise<unknown>,
  describe: (cause: unknown) => string,
): Promise<boolean> {
  return operation.then(
    () => reportCommandResult(id, title, { ok: true }),
    (cause: unknown) => reportCommandResult(id, title, { ok: false, message: describe(cause) }),
  )
}

/** Sonner merges into a toast with the same id, so an earlier failure's duration and description must be cleared. */
export function showSuccessToast(id: string, title: string): void {
  toast.success(title, { id, duration: undefined, description: undefined })
}

/** For a retry that supersedes the failure. */
export function dismissErrorToast(id: string): void {
  toast.dismiss(id)
}

/** The action callback is read at click time, so a changing closure does not re-raise the toast. */
export function useErrorToast(
  id: string,
  title: string,
  error: string | null | undefined,
  action?: ErrorToastAction | undefined,
): void {
  const runAction = useEffectEvent(() => action?.onClick())
  const shown = useRef(false)
  const actionLabel = action?.label
  // No cleanup between updates: a dismiss followed by a re-show would close the new toast.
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
