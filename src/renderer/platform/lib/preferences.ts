import * as Schema from 'effect/Schema'

import { ACCENT_IDS } from '@/renderer/platform/lib/appearance'
import { overviewPeriodSchema } from '@/shared/schemas/overview.js'
import { DEFAULT_SKILLS_THRESHOLDS } from '@/shared/skills-defaults.js'

export const PREFERENCES_STORAGE_KEY = 'watchtower:settings'

export const preferencesSchema = Schema.Struct({
  theme: Schema.Literals(['light', 'dark', 'system']),
  accent: Schema.Literals(ACCENT_IDS),
  reduceMotion: Schema.Boolean,
  defaultPeriod: overviewPeriodSchema,
  onboarded: Schema.Boolean,
  skillsFrequency: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  skillsSpread: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
})
const decodeUnknownResultPreferences = Schema.decodeUnknownResult(preferencesSchema)

export type Preferences = Schema.Schema.Type<typeof preferencesSchema>

// Struct decoding ignores excess keys, so profiles that still carry the retired
// `allowHarnessApiKeyEnv` preference decode unchanged; the key is dropped on the next write.
const storedPreferencesSchema = Schema.Struct({
  state: Schema.Struct({
    theme: Schema.optional(preferencesSchema.fields.theme),
    accent: Schema.optional(preferencesSchema.fields.accent),
    reduceMotion: Schema.optional(preferencesSchema.fields.reduceMotion),
    defaultPeriod: Schema.optional(preferencesSchema.fields.defaultPeriod),
    onboarded: Schema.optional(preferencesSchema.fields.onboarded),
    skillsFrequency: Schema.optional(preferencesSchema.fields.skillsFrequency),
    skillsSpread: Schema.optional(preferencesSchema.fields.skillsSpread),
  }),
  version: Schema.Literal(0),
})
const decodeUnknownResultStoredPreferences = Schema.decodeUnknownResult(storedPreferencesSchema)

export const defaultPreferences: Preferences = Object.freeze({
  theme: 'system',
  accent: 'teal',
  reduceMotion: false,
  defaultPeriod: 'today',
  onboarded: false,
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
    const decoded = decodeUnknownResultStoredPreferences(JSON.parse(encoded))
    if (decoded._tag === 'Failure') return undefined
    return { ...defaultPreferences, ...decoded.success.state }
  } catch {
    return undefined
  }
}

/** Reads the Zustand persist envelope used by existing Watchtower profiles. */
export function readPreferences(storage: PreferenceStorage): Preferences {
  try {
    const encoded = storage.getItem(PREFERENCES_STORAGE_KEY)
    return decodePreferencesValue(encoded) ?? defaultPreferences
  } catch {
    return defaultPreferences
  }
}

/** Writes only the persisted preferences in the current Zustand envelope. */
export function writePreferences(storage: PreferenceStorage, value: Preferences): void {
  try {
    const validated = decodeUnknownResultPreferences(value)
    if (validated._tag === 'Failure') return
    storage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify({ state: validated.success, version: 0 }))
  } catch {
    // Browser storage may be disabled or full. Keep the in-memory preference.
  }
}
