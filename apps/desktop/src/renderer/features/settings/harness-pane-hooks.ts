import type { HarnessSettingsMutation, HarnessSettingsView } from '@watchtower/shared/schemas/harness-settings'
import { useCallback, useEffect, useRef, useState } from 'react'

import { dismissErrorToast, showErrorToast } from '@/renderer/platform/lib/error-toast'

export interface ActionOutcome {
  readonly ok: boolean
  readonly message?: string
}

/** Where a failed action is reported: one toast slot (a repeated failure updates it in place) and its title. */
export interface ActionFailureToast {
  readonly id: string
  readonly title: string
}

const FALLBACK_FAILURE = 'The change could not be saved.'

/**
 * Runs async commands and keeps their pending flag (true while any is in flight). A failure goes to one place: the
 * `error` field, for a form that shows it beside its fields, or, given a `failureToast`, an error toast (a new
 * attempt closes the previous one) for actions whose result is not tied to a field, so it stays visible after a
 * popover or a pane closes.
 */
export function useAction(failureToast?: ActionFailureToast): {
  readonly pending: boolean
  readonly error: string | null
  readonly run: (command: () => Promise<ActionOutcome>) => Promise<boolean>
  readonly clear: () => void
} {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inFlight = useRef(0)
  const toastId = failureToast?.id
  const toastTitle = failureToast?.title
  const run = useCallback(
    async (command: () => Promise<ActionOutcome>) => {
      const fail = (message: string) => {
        if (toastId !== undefined && toastTitle !== undefined) showErrorToast(toastId, toastTitle, message)
        else setError(message)
      }
      inFlight.current += 1
      setPending(true)
      setError(null)
      if (toastId !== undefined) dismissErrorToast(toastId)
      try {
        const outcome = await command()
        if (!outcome.ok) fail(outcome.message ?? FALLBACK_FAILURE)
        return outcome.ok
      } catch {
        fail(FALLBACK_FAILURE)
        return false
      } finally {
        inFlight.current -= 1
        setPending(inFlight.current > 0)
      }
    },
    [toastId, toastTitle],
  )
  const clear = useCallback(() => setError(null), [])
  return { pending, error, run, clear }
}

/** A local draft of `value` that follows the saved value whenever it changes. */
export function useDraft(value: string): readonly [string, (draft: string) => void] {
  const [saved, setSaved] = useState(value)
  const [draft, setDraft] = useState(value)
  if (saved !== value) {
    setSaved(value)
    setDraft(value)
  }
  return [draft, setDraft]
}

export type SettingsWriteResult =
  { readonly ok: true; readonly settings: HarnessSettingsView } | { readonly ok: false; readonly message: string }

/** A mutation, or a function that builds one from the freshest saved settings (null skips the write). */
export type SettingsWriteRequest =
  HarnessSettingsMutation | ((settings: HarnessSettingsView | null) => HarnessSettingsMutation | null)

/** How long one settings write may take before the queue gives up on it and moves on. */
export const SETTINGS_WRITE_TIMEOUT_MS = 30_000

/** Why a builder that declined to write ends in a failure: the instance it meant to change is gone. */
export const WRITE_TARGET_MISSING_MESSAGE = 'This provider no longer exists. Close this and refresh the list.'
export const WRITE_TIMEOUT_MESSAGE = 'Saving took too long. Check the connection and try again.'

export interface SerialSettingsWriter {
  readonly write: (request: SettingsWriteRequest) => Promise<SettingsWriteResult>
  /** Hands the saved view over; it only takes effect while no write is pending. */
  readonly sync: (saved: HarnessSettingsView | null) => void
}

/**
 * Runs settings writes one after another. An instance edit can replace the whole instance (a generated form
 * field), so it must start from what the previous write left, not from the view that still lags behind it;
 * otherwise a name saved a moment earlier would be written back as it was. Each write resolves with its own result,
 * and a builder receives the settings the previous write returned (the saved view while nothing is pending).
 * A builder that returns null found nothing to change (its instance was deleted elsewhere), which is a failure of
 * that write. A write that does not settle within `timeoutMs` fails too, so one lost reply cannot block the queue.
 */
export function createSerialSettingsWriter(
  update: (mutation: HarnessSettingsMutation) => Promise<SettingsWriteResult>,
  initial: HarnessSettingsView | null,
  timeoutMs: number = SETTINGS_WRITE_TIMEOUT_MS,
): SerialSettingsWriter {
  let latest = initial
  let pending = 0
  let tail: Promise<unknown> = Promise.resolve()
  const write = (request: SettingsWriteRequest): Promise<SettingsWriteResult> => {
    pending += 1
    const run = tail.then(async (): Promise<SettingsWriteResult> => {
      const mutation = typeof request === 'function' ? request(latest) : request
      if (mutation === null) {
        return { ok: false, message: latest === null ? 'Settings are not loaded yet.' : WRITE_TARGET_MISSING_MESSAGE }
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      const expired = new Promise<SettingsWriteResult>(resolve => {
        timer = setTimeout(() => resolve({ ok: false, message: WRITE_TIMEOUT_MESSAGE }), timeoutMs)
      })
      try {
        const result = await Promise.race([update(mutation), expired])
        if (result.ok) latest = result.settings
        return result
      } finally {
        clearTimeout(timer)
      }
    })
    const settled = run.finally(() => {
      pending -= 1
    })
    tail = settled.catch(() => undefined)
    return settled
  }
  return {
    write,
    sync: saved => {
      if (pending === 0) latest = saved
    },
  }
}

/**
 * The page's serial settings writer (see `createSerialSettingsWriter`), following the saved view. `update` must be
 * stable for the life of the component: the store's command is.
 */
export function useSerialSettingsWrites(
  saved: HarnessSettingsView | null,
  update: (mutation: HarnessSettingsMutation) => Promise<SettingsWriteResult>,
): (request: SettingsWriteRequest) => Promise<SettingsWriteResult> {
  const [writer] = useState(() => createSerialSettingsWriter(update, saved))
  useEffect(() => {
    writer.sync(saved)
  }, [writer, saved])
  return writer.write
}
