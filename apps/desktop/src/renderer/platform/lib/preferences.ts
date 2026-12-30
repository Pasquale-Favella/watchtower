import { overviewPeriodSchema } from '@watchtower/shared/schemas/overview'
import { DEFAULT_SKILLS_THRESHOLDS } from '@watchtower/shared/skills-defaults'
import * as Schema from 'effect/Schema'

import { ACCENT_IDS } from '@/renderer/platform/lib/appearance'

export const PREFERENCES_STORAGE_KEY = 'watchtower:settings'

export const preferencesSchema = Schema.Struct({
  theme: Schema.Literals(['light', 'dark', 'system']),
  accent: Schema.Literals(ACCENT_IDS),
  reduceMotion: Schema.Boolean,
  defaultPeriod: overviewPeriodSchema,
  workspaceOnboarded: Schema.Boolean,
  analyticsOnboarded: Schema.Boolean,
  designOnboarded: Schema.Boolean,
  skillsFrequency: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  skillsSpread: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
})
const decodePreferences = Schema.decodeUnknownResult(preferencesSchema)

export type Preferences = Schema.Schema.Type<typeof preferencesSchema>

// Excess keys are ignored, so profiles with the retired `allowHarnessApiKeyEnv` still decode; the next write drops it.
const storedPreferencesSchema = Schema.Struct({
  state: Schema.Struct({
    theme: Schema.optional(preferencesSchema.fields.theme),
    accent: Schema.optional(preferencesSchema.fields.accent),
    reduceMotion: Schema.optional(preferencesSchema.fields.reduceMotion),
    defaultPeriod: Schema.optional(preferencesSchema.fields.defaultPeriod),
    workspaceOnboarded: Schema.optional(preferencesSchema.fields.workspaceOnboarded),
    analyticsOnboarded: Schema.optional(preferencesSchema.fields.analyticsOnboarded),
    designOnboarded: Schema.optional(preferencesSchema.fields.designOnboarded),
    // Retired single-tour flag that covered Analytics only, so it counts as that tour and not the Workspace one.
    // Dropped on the next write.
    onboarded: Schema.optional(Schema.Boolean),
    skillsFrequency: Schema.optional(preferencesSchema.fields.skillsFrequency),
    skillsSpread: Schema.optional(preferencesSchema.fields.skillsSpread),
  }),
  version: Schema.Literal(0),
})
const decodeStoredPreferences = Schema.decodeUnknownResult(storedPreferencesSchema)

export const defaultPreferences: Preferences = Object.freeze({
  theme: 'system',
  accent: 'teal',
  reduceMotion: false,
  defaultPeriod: 'today',
  workspaceOnboarded: false,
  analyticsOnboarded: false,
  designOnboarded: false,
  skillsFrequency: DEFAULT_SKILLS_THRESHOLDS.frequency,
  skillsSpread: DEFAULT_SKILLS_THRESHOLDS.spread,
})

export interface PreferenceStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  subscribe(listener: (value: string | null) => void): () => void
}

export function decodePreferencesValue(encoded: string | null): Preferences | undefined {
  if (encoded === null) return defaultPreferences
  try {
    const decoded = decodeStoredPreferences(JSON.parse(encoded))
    if (decoded._tag === 'Failure') return undefined
    const { onboarded, ...state } = decoded.success.state
    return { ...defaultPreferences, ...(onboarded === undefined ? {} : { analyticsOnboarded: onboarded }), ...state }
  } catch {
    return undefined
  }
}

export function readPreferences(storage: PreferenceStorage): Preferences {
  try {
    const encoded = storage.getItem(PREFERENCES_STORAGE_KEY)
    return decodePreferencesValue(encoded) ?? defaultPreferences
  } catch {
    return defaultPreferences
  }
}

export function writePreferences(storage: PreferenceStorage, value: Preferences): void {
  try {
    const validated = decodePreferences(value)
    if (validated._tag === 'Failure') return
    storage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify({ state: validated.success, version: 0 }))
  } catch {
    // storage may be disabled or full; keep the in-memory preference
  }
}
