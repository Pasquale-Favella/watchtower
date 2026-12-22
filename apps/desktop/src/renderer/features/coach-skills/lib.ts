import type { SkillCandidate } from '@watchtower/shared/schemas/skills'

/** The same name can come from different sources (skill vs bash). */
export function candidateKey(d: SkillCandidate): string {
  return `${d.source}\0${d.name}`
}

/**
 * Evidence only, no prescribed skill shape: the harness knows its own SKILL.md conventions. Keep in sync with
 * buildLedgerBriefing; this prompt carries the evidence on turns without a briefing.
 */
export function craftSkillPrompt(candidate: SkillCandidate): string {
  const kind = candidate.source === 'bash' ? 'command' : candidate.source === 'tool' ? 'tool' : 'skill'
  const sessions = `${candidate.spreadSessions} ${candidate.spreadSessions === 1 ? 'session' : 'sessions'}`
  const projects = `${candidate.spreadProjects} ${candidate.spreadProjects === 1 ? 'project' : 'projects'}`
  const tick = '`'
  // Embedded inside code backticks, so a backtick or newline would break the markdown bullet.
  const clean = (text: string): string => text.split('\n')[0]!.replace(/`/g, '').trim()
  const sample = clean(candidate.sample)
  // Newest first.
  const evidence = candidate.sourceSessions
    .slice(0, 3)
    .map(s => ({ ...s, project: clean(s.project) }))
    .filter(s => s.project.length > 0)
    .map(
      s =>
        `${tick}${s.project}${tick} · ${s.date} · ${s.turns} turn${s.turns === 1 ? '' : 's'} · ${s.costUSD.toFixed(2)} USD`,
    )
  return [
    `Craft a SKILL.md for the ${kind} ${tick}${candidate.name}${tick} — a recurring pattern in my workflow:`,
    `- Frequency: ${candidate.frequency} occurrences across ${sessions} / ${projects}`,
    `- Cost: ${candidate.costUSD.toFixed(2)} USD across ${candidate.turns} turn${candidate.turns === 1 ? '' : 's'}`,
    ...(sample ? [`- Sample: ${tick}${sample}${tick}`] : []),
    ...(evidence.length > 0 ? [`- Evidence: ${evidence.join('; ')}`] : []),
    '',
    `Ground it in my real usage: query ${tick}ledger_skills${tick} for this pattern's detection payload and sample, and ${tick}ledger_calls${tick} for the actual invocation rows. The examples must quote the real invocations — the command or tool call I actually made, verbatim. Never invent commands or specifics the data does not show; if the data is thin, keep the skill lean rather than padded.`,
    '',
    'Write it in the SKILL.md format your own harness reads — you know your conventions better than a template here would. Return the SKILL.md as your answer; we can refine it together in follow-up turns.',
  ].join('\n')
}
