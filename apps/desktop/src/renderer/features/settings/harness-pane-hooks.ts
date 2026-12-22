import type { HarnessSettingsMutation, HarnessSettingsView } from '@watchtower/shared/schemas/harness-settings'
import { useCallback, useEffect, useRef, useState } from 'react'

import { dismissErrorToast, showErrorToast } from '@/renderer/platform/lib/error-toast'

export interface ActionOutcome {
  readonly ok: boolean
  readonly message?: string
}

export interface ActionFailureToast {
  readonly id: string
  readonly title: string
}

const FALLBACK_FAILURE = 'The change could not be saved.'

/**
 * Pending while any action is in flight. Pass a `failureToast` when no field shows the `error`, so a failure stays
 * visible after a popover or pane closes.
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

/** Follows the saved value whenever it changes. */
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

/** A builder gets the freshest saved settings (null skips the write). */
export type SettingsWriteRequest =
  HarnessSettingsMutation | ((settings: HarnessSettingsView | null) => HarnessSettingsMutation | null)

/** After this the queue gives up on a write and moves on. */
export const SETTINGS_WRITE_TIMEOUT_MS = 30_000

/** Shown when a builder declines to write: its instance is gone. */
export const WRITE_TARGET_MISSING_MESSAGE = 'This provider no longer exists. Close this and refresh the list.'
export const WRITE_TIMEOUT_MESSAGE = 'Saving took too long. Check the connection and try again.'

export interface SerialSettingsWriter {
  readonly write: (request: SettingsWriteRequest) => Promise<SettingsWriteResult>
  /** Only takes effect while no write is pending. */
  readonly sync: (saved: HarnessSettingsView | null) => void
}

/**
 * An instance edit can replace the whole instance, so it must start from what the previous write returned; the lagging
 * saved view would undo a name saved a moment earlier. A builder that returns null fails that write. A write that
 * misses `timeoutMs` fails too, so one lost reply cannot block the queue.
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

/** `update` must be stable for the life of the component. */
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
