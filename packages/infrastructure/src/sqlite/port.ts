import { basename, dirname } from 'node:path'

import type { ParsedApiCall } from '@watchtower/core/domain/observations/types'
import type { ScanPricing } from '@watchtower/core/domain/pricing/scan-pricing'
import {
  type MappedCall,
  type MappedFile,
  mappedFileSchema,
  type MappedSession,
  type MappedSource,
  type MappedTurn,
  type PortInput,
} from '@watchtower/shared/schemas/port'
import * as Schema from 'effect/Schema'

import { cachedTurnToClassified } from '../ingestion/parser.js'
import type { CachedCall } from '../ingestion/session-cache.js'

const decodeMappedFile = Schema.decodeSync(mappedFileSchema)

export type {
  FileVerdict,
  MappedCall,
  MappedFile,
  MappedFingerprint,
  MappedSession,
  MappedSource,
  MappedTurn,
  PortInput,
} from '@watchtower/shared/schemas/port'

/**
 * Uses the same classifier and pricing seam as a re-parse, computed once at port-in and never on a read (ADR 0002).
 */
export function mapFileToLedgerRows(input: PortInput, pricing: ScanPricing): MappedFile {
  const { provider, envFingerprint, filePath, cachedFile, repoUrl, project, workingDirectory } = input

  // The branch carries forward across the full turn list, so the stored branch matches a re-parse.
  let carriedBranch: string | undefined
  const classifiedTurns = cachedFile.turns.map(turn => {
    if (turn.gitBranch) carriedBranch = turn.gitBranch
    return cachedTurnToClassified(turn, carriedBranch, pricing)
  })
  const everHadBranch = carriedBranch !== undefined

  // The canonical session id lives on the cached turns: the file basename is an id only in Claude's layout (Copilot
  // OTel files are `events.jsonl` under a UUID directory, OpenCode keys are `opencode.db:ses_xxx`).
  const sessionId = classifiedTurns[0]?.sessionId || basename(filePath, '.jsonl')
  const dirName = basename(dirname(filePath)) || sessionId
  // Generic providers stamp the absolute checkout on each call but never on the file, and discovery may not forward
  // `workingDirectory`.
  let firstCallWorkingDirectory: string | undefined
  let firstCallProjectPath: string | undefined
  for (const turn of cachedFile.turns) {
    for (const call of turn.calls) {
      if (!firstCallWorkingDirectory && typeof call.workingDirectory === 'string' && call.workingDirectory.trim()) {
        firstCallWorkingDirectory = call.workingDirectory
      }
      if (!firstCallProjectPath && typeof call.projectPath === 'string' && call.projectPath.trim()) {
        firstCallProjectPath = call.projectPath
      }
      if (firstCallWorkingDirectory && firstCallProjectPath) break
    }
    if (firstCallWorkingDirectory && firstCallProjectPath) break
  }
  // `canonicalProjectName` and `canonicalCwd` are set only for Claude worktrees; other providers need the discovery
  // metadata or they degrade to a directory name.
  const projectPath =
    cachedFile.canonicalCwd ?? workingDirectory ?? firstCallWorkingDirectory ?? firstCallProjectPath ?? dirName
  const projectName = project ?? cachedFile.canonicalProjectName ?? dirName

  // No date filter at port-in: range slicing happens at query time.
  const prLinks = new Set<string>()
  for (const turn of classifiedTurns) {
    for (const ref of turn.prRefs ?? []) prLinks.add(ref)
  }
  for (const ref of cachedFile.prLinks ?? []) prLinks.add(ref)

  const session: MappedSession = {
    sessionId,
    project: projectName,
    projectPath,
    workingDirectory: workingDirectory ?? cachedFile.workingDirectory ?? firstCallWorkingDirectory ?? null,
    canonicalProject: cachedFile.canonicalProjectName ?? null,
    canonicalCwd: cachedFile.canonicalCwd ?? null,
    agentType: cachedFile.agentType ?? null,
    title: cachedFile.title ?? null,
    prLinks: [...prLinks].sort(),
    isSidechain: cachedFile.isSidechain ?? false,
    parentSessionId: cachedFile.parentSessionId ?? null,
    agentSpawnLinks: cachedFile.agentSpawnLinks ?? {},
    mcpInventory: cachedFile.mcpInventory,
    everHadBranch,
    ambiguousSpawnAgentIds: cachedFile.ambiguousSpawnAgentIds ?? [],
  }

  const turns: MappedTurn[] = []
  const calls: MappedCall[] = []
  cachedFile.turns.forEach((cachedTurn, turnIndex) => {
    const classified = classifiedTurns[turnIndex]!
    turns.push({
      sessionId,
      turnIndex,
      timestamp: classified.timestamp,
      userMessage: classified.userMessage,
      gitBranch: classified.gitBranch ?? null,
      prRefs: classified.prRefs ?? [],
      spawnToolUseIds: classified.spawnToolUseIds ?? [],
      category: classified.category,
      subCategory: classified.subCategory ?? null,
      retries: classified.retries,
      hasEdits: classified.hasEdits,
    })
    cachedTurn.calls.forEach((rawCall, callIndex) => {
      const call = classified.assistantCalls[callIndex]!
      calls.push(mapCallToLedgerRow(session, turnIndex, callIndex, call, rawCall, cachedFile.agentType))
    })
  })

  const source: MappedSource = {
    provider,
    envFingerprint,
    filePath,
    repoUrl,
    fingerprint: cachedFile.fingerprint,
  }

  // A bad mapping must fail here, never become a corrupt ledger row.
  return decodeMappedFile({ source, session, turns, calls })
}

function mapCallToLedgerRow(
  session: MappedSession,
  turnIndex: number,
  callIndex: number,
  call: ParsedApiCall,
  raw: CachedCall,
  agentType: string | undefined,
): MappedCall {
  return {
    sessionId: session.sessionId,
    turnIndex,
    callIndex,
    dedupKey: raw.deduplicationKey || null,
    provider: call.provider,
    model: call.model,
    timestamp: call.timestamp,
    speed: call.speed,
    project: raw.project ?? session.project,
    projectPath: raw.projectPath ?? session.projectPath,
    workingDirectory: raw.workingDirectory ?? session.workingDirectory,
    baseCostUSD: call.costUSD,
    isEstimated: call.isEstimated ?? false,
    savingsUSD: call.savingsUSD ?? 0,
    savingsBaselineModel: call.savingsBaselineModel ?? null,
    inputTokens: call.usage.inputTokens,
    outputTokens: call.usage.outputTokens,
    cacheCreationInputTokens: call.usage.cacheCreationInputTokens,
    cacheReadInputTokens: call.usage.cacheReadInputTokens,
    cachedInputTokens: call.usage.cachedInputTokens,
    reasoningTokens: call.usage.reasoningTokens,
    webSearchRequests: call.usage.webSearchRequests,
    cacheCreationOneHourTokens: call.cacheCreationOneHourTokens ?? 0,
    agentType: agentType ?? null,
    tools: call.tools,
    mcpTools: call.mcpTools,
    skills: call.skills,
    subagentTypes: call.subagentTypes,
    bashCommands: call.bashCommands,
    toolSequence: call.toolSequence ?? [],
    // cachedCallToApiCall drops these fields, so they are read off the cached call. tool_errors and edit_failed are
    // NOT NULL: absent means 0.
    locAdded: raw.locAdded ?? null,
    locRemoved: raw.locRemoved ?? null,
    interrupted: raw.interrupted ?? false,
    userModified: raw.userModified ?? false,
    toolErrors: raw.toolErrors ?? 0,
    editFailed: raw.editFailed ?? 0,
  }
}
