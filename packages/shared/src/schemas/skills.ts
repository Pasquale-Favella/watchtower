import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import { DEFAULT_SKILLS_THRESHOLDS } from '../skills-defaults.js'

export { DEFAULT_SKILLS_THRESHOLDS } from '../skills-defaults.js'

const finiteNumber = Schema.Finite
const writable = Schema.mutableKey
const mutableArray = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) => Schema.mutable(Schema.Array(schema))
const positiveInteger = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

/**
 * `skill`: explicit skills and classifier capabilities. `bash`: normalized recurring commands.
 * `tool`: non-primitive tools.
 */
export const skillsSourceSchema = Schema.Literals(['skill', 'bash', 'tool'])
export type SkillsSource = Schema.Schema.Type<typeof skillsSourceSchema>

/**
 * Splits candidates into drafts and opportunities. The renderer owns the values and sends them with
 * every request.
 */
export const skillsThresholdsSchema = Schema.Struct({
  frequency: writable(
    positiveInteger.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_SKILLS_THRESHOLDS.frequency))),
  ),
  spread: writable(positiveInteger.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_SKILLS_THRESHOLDS.spread)))),
})
export type SkillsThresholds = Schema.Schema.Type<typeof skillsThresholdsSchema>

/** Newest first, capped per candidate. */
export const candidateSourceSessionSchema = Schema.Struct({
  sessionId: writable(Schema.String),
  project: writable(Schema.String),
  date: writable(Schema.String),
  turns: writable(finiteNumber),
  costUSD: writable(finiteNumber),
})
export type CandidateSourceSession = Schema.Schema.Type<typeof candidateSourceSessionSchema>

/**
 * `name` is normalized: a skill id, capability, bash command or tool name. The same shape serves
 * drafts and opportunities.
 */
export const skillCandidateSchema = Schema.Struct({
  name: writable(Schema.String),
  source: writable(skillsSourceSchema),
  frequency: writable(finiteNumber),
  spreadSessions: writable(finiteNumber),
  spreadProjects: writable(finiteNumber),
  costUSD: writable(finiteNumber),
  turns: writable(finiteNumber),
  /** Newest occurrence; the evidence sort key. */
  latest: writable(Schema.String),
  /** First raw occurrence: the bash command before normalization, or the skill id. */
  sample: writable(Schema.String),
  sourceSessions: writable(mutableArray(candidateSourceSessionSchema)),
})
export type SkillCandidate = Schema.Schema.Type<typeof skillCandidateSchema>

/** An installed skill never invoked in the current scope. */
export const ghostSkillSchema = Schema.Struct({
  name: writable(Schema.String),
  /** The skills directory it was found in, such as ~/.claude/skills. */
  root: writable(Schema.String),
})
export type GhostSkill = Schema.Schema.Type<typeof ghostSkillSchema>

/** Persists across a ledger clear, so the detector never brings the pattern back. */
export const skillsDismissalSchema = Schema.Struct({
  source: writable(skillsSourceSchema),
  name: writable(Schema.String),
  reason: writable(Schema.String),
  created: writable(Schema.String),
})
export type SkillsDismissal = Schema.Schema.Type<typeof skillsDismissalSchema>

export const skillsDismissalRequestSchema = Schema.Struct({
  source: writable(skillsSourceSchema),
  name: writable(Schema.String),
  reason: writable(Schema.String),
})
export type SkillsDismissalRequest = Schema.Schema.Type<typeof skillsDismissalRequestSchema>

export const skillsDismissalResultSchema = Schema.Union([
  Schema.Struct({ ok: writable(Schema.Literal(true)) }),
  Schema.Struct({ ok: writable(Schema.Literal(false)), error: writable(Schema.String) }),
])
export type SkillsDismissalResult = Schema.Schema.Type<typeof skillsDismissalResultSchema>

/** Only a path the user confirmed in the OS save dialog is written. */
export const skillsSaveRequestSchema = Schema.Struct({
  name: writable(Schema.String),
  content: writable(Schema.String),
})
export type SkillsSaveRequest = Schema.Schema.Type<typeof skillsSaveRequestSchema>

export const skillsSaveResultSchema = Schema.Union([
  Schema.Struct({ ok: writable(Schema.Literal(true)), path: writable(Schema.String) }),
  Schema.Struct({ ok: writable(Schema.Literal(false)), error: writable(Schema.String) }),
])
export type SkillsSaveResult = Schema.Schema.Type<typeof skillsSaveResultSchema>

export const skillsPayloadSchema = Schema.Struct({
  period: writable(
    Schema.Struct({ start: writable(Schema.NullOr(Schema.String)), end: writable(Schema.NullOr(Schema.String)) }),
  ),
  summary: writable(
    Schema.Struct({
      sessions: writable(finiteNumber),
      calls: writable(finiteNumber),
      skillEvents: writable(finiteNumber),
      bashEvents: writable(finiteNumber),
      toolEvents: writable(finiteNumber),
      drafts: writable(finiteNumber),
      opportunities: writable(finiteNumber),
      ghosts: writable(finiteNumber),
    }),
  ),
  drafts: writable(mutableArray(skillCandidateSchema)),
  opportunities: writable(mutableArray(skillCandidateSchema)),
  ghosts: writable(mutableArray(ghostSkillSchema)),
})
export type SkillsPayload = Schema.Schema.Type<typeof skillsPayloadSchema>
