import type { SkillCandidate } from '../schemas/skills.js'

/**
 * Built from normalized evidence only, never from transcripts or session text. Works offline, as
 * the fallback when no harness writes the prose.
 */

const SOURCE_VERB: Record<SkillCandidate['source'], string> = {
  skill: 'Invokes the',
  bash: 'Runs',
  tool: 'Uses the',
}

export function describeCandidate(candidate: SkillCandidate): string {
  const kind = candidate.source === 'bash' ? 'command pattern' : candidate.source === 'tool' ? 'tool usage' : 'skill'
  return `${SOURCE_VERB[candidate.source]} \`${candidate.name}\` — a recurring ${kind} in your workflow`
}

export function slugifyCandidateName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'skill'
}

function evidenceSummary(candidate: SkillCandidate): string {
  const sessions = `${candidate.spreadSessions} ${candidate.spreadSessions === 1 ? 'session' : 'sessions'}`
  const projects = `${candidate.spreadProjects} ${candidate.spreadProjects === 1 ? 'project' : 'projects'}`
  return `${candidate.frequency} ${candidate.frequency === 1 ? 'occurrence' : 'occurrences'} across ${sessions} / ${projects} in the current scope (${candidate.turns} ${candidate.turns === 1 ? 'turn' : 'turns'}, ${candidate.costUSD.toFixed(2)} USD)`
}

export function assembleDraftMarkdown(candidate: SkillCandidate): string {
  const example =
    candidate.source === 'bash' && candidate.sample ? `\`\`\`sh\n${candidate.sample}\n\`\`\`` : `\`${candidate.name}\``
  return [
    `# ${candidate.name}`,
    '',
    `> Template draft — generated locally from normalized evidence (no LLM). Harness-authored prose can replace this body.`,
    '',
    '## Description',
    describeCandidate(candidate),
    '',
    '## When to use',
    `Reach for this when your workflow needs to ${candidate.source === 'bash' ? `run \`${candidate.name}\`` : candidate.source === 'tool' ? `drive the \`${candidate.name}\` tool` : `apply the \`${candidate.name}\` capability`} — observed ${evidenceSummary(candidate)}.`,
    '',
    '## Example',
    example,
    '',
    '## Evidence',
    `- Frequency: ${candidate.frequency}`,
    `- Spread: ${candidate.spreadSessions} session(s) / ${candidate.spreadProjects} project(s)`,
    `- Cost: ${candidate.costUSD.toFixed(2)} USD`,
    `- Turns: ${candidate.turns}`,
    '',
    ...candidate.sourceSessions
      .slice(0, 3)
      .map(
        session =>
          `- ${session.date} · ${session.project} (${session.sessionId}) — ${session.turns} turn(s), ${session.costUSD.toFixed(2)} USD`,
      ),
    '',
  ].join('\n')
}
