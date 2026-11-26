import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { HarnessSettingsMutation, HarnessSettingsView } from '@/shared/schemas/harness-settings.js'

export interface ActionOutcome {
  readonly ok: boolean
  readonly message?: string
}

/** Runs async commands and keeps their pending flag (true while any is in flight) and the latest inline error. */
export function useAction(): {
  readonly pending: boolean
  readonly error: string | null
  readonly run: (command: () => Promise<ActionOutcome>) => Promise<boolean>
  readonly clear: () => void
} {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inFlight = useRef(0)
  const run = useCallback(async (command: () => Promise<ActionOutcome>) => {
    inFlight.current += 1
    setPending(true)
    setError(null)
    try {
      const outcome = await command()
      if (!outcome.ok) setError(outcome.message ?? 'The change could not be saved.')
      return outcome.ok
    } catch {
      setError('The change could not be saved.')
      return false
    } finally {
      inFlight.current -= 1
      setPending(inFlight.current > 0)
    }
  }, [])
  const clear = useCallback(() => setError(null), [])
  return { pending, error, run, clear }
}

/**
 * The values last sent for one group of settings. A save only shows in the saved view once it returned, so a second
 * commit made meanwhile must start from what the first one sent, not from the old saved view; otherwise it would
 * write the old values back. Use `get` and `set` in event handlers. It follows `saved` again once no save is pending
 * (including after a failed one).
 */
export function useCommittedValues<T>(
  saved: T,
  pending: boolean,
): { readonly get: () => T; readonly set: (next: T) => void } {
  const committed = useRef(saved)
  useEffect(() => {
    if (!pending) committed.current = saved
  }, [saved, pending])
  return useMemo(
    () => ({
      get: () => committed.current,
      set: (next: T) => {
        committed.current = next
      },
    }),
    [],
  )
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
