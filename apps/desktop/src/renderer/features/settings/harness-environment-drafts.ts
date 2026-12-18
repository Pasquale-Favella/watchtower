import {
  HARNESS_REDACTED_VALUE,
  HARNESS_SETTINGS_LIMITS,
  harnessEnvironmentNameSchema,
  type HarnessEnvironmentVariableInput,
  type HarnessEnvironmentVariableView,
} from '@watchtower/shared/schemas/harness-settings'
import * as Schema from 'effect/Schema'

// ── Environment variables ────────────────────────────────────────────────────

export interface EnvironmentDraft {
  readonly id: string
  readonly name: string
  readonly sensitive: boolean
  /** Plaintext being edited. Empty for a stored sensitive value that was not touched. */
  readonly value: string
  /** The value is held encrypted in main and shown redacted until replaced. */
  readonly stored: boolean
  /** Name under which the stored value exists; a rename needs the value re-entered. */
  readonly savedName: string | null
}

export const isEnvironmentName = Schema.is(harnessEnvironmentNameSchema)

export function environmentToDrafts(
  environment: readonly HarnessEnvironmentVariableView[] | undefined,
): EnvironmentDraft[] {
  return (environment ?? []).map(variable =>
    variable.sensitive
      ? {
          id: `env:${variable.name}`,
          name: variable.name,
          sensitive: true,
          value: '',
          stored: true,
          savedName: variable.name,
        }
      : {
          id: `env:${variable.name}`,
          name: variable.name,
          sensitive: false,
          value: variable.value,
          stored: false,
          savedName: null,
        },
  )
}

export function emptyEnvironmentDraft(id: string): EnvironmentDraft {
  return { id, name: '', sensitive: false, value: '', stored: false, savedName: null }
}

export function renameEnvironmentDraft(draft: EnvironmentDraft, name: string): EnvironmentDraft {
  const renamedStored = draft.stored && name !== draft.savedName
  return renamedStored ? { ...draft, name, stored: false, value: '' } : { ...draft, name }
}

export function editEnvironmentDraftValue(draft: EnvironmentDraft, value: string): EnvironmentDraft {
  return { ...draft, value, stored: false }
}

/**
 * A stored value cannot be revealed, so turning "sensitive" off asks for the value again (the row is incomplete until
 * it is typed, see `environmentDraftsToInput`). Turning it back on before anything was typed keeps the stored secret.
 */
export function setDraftSensitive(draft: EnvironmentDraft, sensitive: boolean): EnvironmentDraft {
  if (draft.sensitive === sensitive) return draft
  if (draft.stored) return { ...draft, sensitive, stored: false, value: '' }
  if (sensitive && draft.savedName !== null && draft.name === draft.savedName && draft.value === '') {
    return { ...draft, sensitive, stored: true }
  }
  return { ...draft, sensitive }
}

/** An untouched empty row (no name, no value) is not an error, just not saved. */
function isBlankDraft(draft: EnvironmentDraft): boolean {
  return draft.name.trim() === '' && draft.value === '' && !draft.stored
}

export type EnvironmentCommit =
  | { readonly ok: true; readonly environment: HarnessEnvironmentVariableInput[] }
  | { readonly ok: false; readonly message: string }

export function environmentDraftsToInput(drafts: readonly EnvironmentDraft[]): EnvironmentCommit {
  const environment: HarnessEnvironmentVariableInput[] = []
  const seen = new Set<string>()
  for (const draft of drafts) {
    if (isBlankDraft(draft)) continue
    const name = draft.name.trim()
    if (name === '') return { ok: false, message: 'Every variable needs a name.' }
    if (!isEnvironmentName(name))
      return {
        ok: false,
        message: `"${name}" is not a valid name. Use letters, digits and underscores, not starting with a digit.`,
      }
    if (seen.has(name)) return { ok: false, message: `"${name}" is listed more than once.` }
    seen.add(name)
    if (draft.value.length > HARNESS_SETTINGS_LIMITS.environmentValue)
      return { ok: false, message: `The value of ${name} is too long.` }
    if (draft.value.includes('\0')) return { ok: false, message: `The value of ${name} contains a NUL character.` }
    if (draft.sensitive) {
      if (draft.stored && draft.savedName === name) {
        environment.push({ name, sensitive: true, value: HARNESS_REDACTED_VALUE })
        continue
      }
      if (draft.value === '') return { ok: false, message: `Enter a value for ${name}.` }
      environment.push({ name, sensitive: true, value: draft.value })
    } else {
      // A secret that was un-marked keeps `savedName` but has no value to send. An empty plain variable would
      // overwrite the stored secret, so the value has to be entered first.
      if (draft.savedName !== null && draft.value === '') return { ok: false, message: `Enter a value for ${name}.` }
      environment.push({ name, sensitive: false, value: draft.value })
    }
  }
  if (environment.length > HARNESS_SETTINGS_LIMITS.environmentVariables)
    return { ok: false, message: `At most ${HARNESS_SETTINGS_LIMITS.environmentVariables} variables are allowed.` }
  return { ok: true, environment }
}

/** True when sending `environment` would change nothing (sensitive values compared by their redaction marker only). */
export function isEnvironmentUnchanged(
  environment: readonly HarnessEnvironmentVariableInput[],
  saved: readonly HarnessEnvironmentVariableView[] | undefined,
): boolean {
  const current = saved ?? []
  if (environment.length !== current.length) return false
  return environment.every((variable, index) => {
    const other = current[index]
    if (!other || other.name !== variable.name || other.sensitive !== variable.sensitive) return false
    if (variable.sensitive) return typeof variable.value === 'object'
    return other.sensitive === false && other.value === variable.value
  })
}

function isUnchangedSince(draft: EnvironmentDraft, sent: readonly EnvironmentDraft[]): boolean {
  const earlier = sent.find(candidate => candidate.id === draft.id)
  return earlier !== undefined && isCleanDraft(draft, { ...earlier, name: earlier.name.trim() })
}

function isRemovedUntouched(
  draft: EnvironmentDraft,
  previous: EnvironmentDraft | undefined,
  sent: readonly EnvironmentDraft[],
): boolean {
  return (previous !== undefined && isCleanDraft(draft, previous)) || isUnchangedSince(draft, sent)
}

function isUnchangedFromPrevious(draft: EnvironmentDraft, previous: EnvironmentDraft | undefined): boolean {
  return previous !== undefined && isCleanDraft(draft, previous)
}

function isCleanDraft(draft: EnvironmentDraft, saved: EnvironmentDraft): boolean {
  return (
    draft.name.trim() === saved.name &&
    draft.sensitive === saved.sensitive &&
    draft.value === saved.value &&
    draft.stored === saved.stored
  )
}

/**
 * Follows the stored view when it changes (another window, a refetch, the result of a save) without losing edits:
 * rows that match the stored variable are refreshed from it and keep their ids; a row with unsaved changes (a typed
 * value, a renamed or un-marked variable, a new row) stays as the user left it, in the place of the variable it edits.
 * Stored secrets that no longer exist are dropped. Variables that appeared elsewhere are listed.
 *
 * `sent` is what the last save carried. A row still identical to it has no edits since, even though it cannot equal
 * the stored view (a typed secret is stored redacted), so it follows the stored view too.
 */
export function reconcileEnvironmentDrafts(
  current: readonly EnvironmentDraft[],
  saved: readonly HarnessEnvironmentVariableView[] | undefined,
  sent: readonly EnvironmentDraft[] = [],
  previous: readonly HarnessEnvironmentVariableView[] | undefined = undefined,
): EnvironmentDraft[] {
  const savedDrafts = environmentToDrafts(saved)
  const previousByName = new Map(environmentToDrafts(previous).map(draft => [draft.name, draft]))
  const savedByName = new Map(savedDrafts.map(draft => [draft.name, draft]))
  /** The current row that stands for each stored variable. */
  const standingFor = new Map<string, EnvironmentDraft>()
  const unsaved: EnvironmentDraft[] = []
  for (const draft of current) {
    const name = draft.name.trim()
    const match = savedByName.get(name)
    if (match !== undefined && !standingFor.has(name)) {
      const clean = isCleanDraft(draft, match) || isUnchangedSince(draft, sent)
      standingFor.set(name, clean ? { ...match, id: draft.id } : draft)
      continue
    }
    // A renamed row that has not been saved yet still edits the variable it started from.
    const origin = draft.savedName ?? (draft.id.startsWith('env:') ? draft.id.slice(4) : null)
    if (origin !== null && savedByName.has(origin) && !standingFor.has(origin)) {
      standingFor.set(origin, draft)
    } else if (
      origin !== null &&
      !savedByName.has(origin) &&
      isRemovedUntouched(draft, previousByName.get(origin), sent)
    ) {
      // The stored variable went away (Reset, another window) and this row still shows it unedited: drop it.
      continue
    } else if (origin === null && isUnchangedFromPrevious(draft, previousByName.get(name))) {
      // A row typed in this session (its id is not derived from a stored name) that was saved and not edited since.
      continue
    } else if (!draft.stored) {
      unsaved.push(draft)
    }
  }
  return [...savedDrafts.map(draft => standingFor.get(draft.name) ?? draft), ...unsaved]
}
