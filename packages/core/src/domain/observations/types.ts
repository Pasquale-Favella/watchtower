export type TokenUsage = {
  inputTokens: number
  outputTokens: number
  cacheCreationInputTokens: number
  cacheReadInputTokens: number
  cachedInputTokens: number
  reasoningTokens: number
  webSearchRequests: number
}

export type ToolUseBlock = {
  type: 'tool_use'
  id: string
  name: string
  input: Record<string, unknown>
}

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string }
  | ToolUseBlock
  | { type: string; [key: string]: unknown }

export type ApiUsage = {
  input_tokens: number
  output_tokens: number
  cache_creation_input_tokens?: number
  cache_creation?: {
    ephemeral_5m_input_tokens?: number
    ephemeral_1h_input_tokens?: number
  }
  cache_read_input_tokens?: number
  server_tool_use?: {
    web_search_requests?: number
    web_fetch_requests?: number
  }
  speed?: 'standard' | 'fast'
  // Claude Code advisor sub-usage. `advisor_message` records are the advisor model's own tokens,
  // not included in the totals above; `message` records mirror the main model and already are.
  iterations?: ApiUsageIteration[]
}

export type ApiUsageIteration = {
  type?: string
  model?: string
  input_tokens?: number
  output_tokens?: number
  cache_creation_input_tokens?: number
  cache_creation?: {
    ephemeral_5m_input_tokens?: number
    ephemeral_1h_input_tokens?: number
  }
  cache_read_input_tokens?: number
  server_tool_use?: {
    web_search_requests?: number
    web_fetch_requests?: number
  }
  speed?: 'standard' | 'fast'
}

export type AssistantMessageContent = {
  model: string
  id?: string
  type: 'message'
  role: 'assistant'
  content: ContentBlock[]
  usage: ApiUsage
  stop_reason?: string
}

export type JournalEntry = {
  type: string
  uuid?: string
  parentUuid?: string | null
  timestamp?: string
  sessionId?: string
  cwd?: string
  version?: string
  gitBranch?: string
  promptId?: string
  message?: AssistantMessageContent | { role: 'user'; content: string | ContentBlock[] }
  isSidechain?: boolean
  [key: string]: unknown
}

export type ParsedTurn = {
  userMessage: string
  assistantCalls: ParsedApiCall[]
  timestamp: string
  sessionId: string
  // Claude only. The cache stores it per turn only when it changes.
  gitBranch?: string
  // Sorted and unique. From Claude's `pr-link` entries, URLs in the user message, or correlated
  // sessions.
  prRefs?: string[]
  // Claude only. `tool_use` ids of the turn's Agent/Task spawns, used to fold subagents into this
  // turn.
  spawnToolUseIds?: string[]
}

export type ParsedApiCall = {
  provider: string
  model: string
  /** Model id as the provider recorded it; present only when an alias changed `model`. */
  rawModel?: string
  usage: TokenUsage
  costUSD: number
  tools: string[]
  mcpTools: string[]
  skills: string[]
  subagentTypes: string[]
  hasAgentSpawn: boolean
  hasPlanMode: boolean
  speed: 'standard' | 'fast'
  timestamp: string
  bashCommands: string[]
  deduplicationKey: string
  cacheCreationOneHourTokens?: number
  toolSequence?: ToolCall[][]
  // Claude only. Parse-time value aggregated into the turn's `spawnToolUseIds`; never cached per
  // call.
  spawnToolUseIds?: string[]
  // When set, `costUSD` is 0 (local model) and this is what the same tokens would cost on
  // `savingsBaselineModel`.
  savingsUSD?: number
  savingsBaselineModel?: string
  isLocalSavings?: boolean
  // The cost comes from estimated token counts (Warp, Kiro and Cursor derive tokens from content
  // length). Display only; never changes totals.
  isEstimated?: boolean
  // Line counts from tool-result diffs, never patch text; omitted when zero.
  locAdded?: number
  locRemoved?: number
  // From Claude `toolUseResult.interrupted` / `userModified`; omitted when false.
  interrupted?: boolean
  userModified?: boolean
  // Tool results flagged `is_error`; stderr alone is not counted because warnings go there. Omitted
  // at 0.
  toolErrors?: number
  editFailed?: number
}

export type ToolCall = {
  tool: string
  file?: string
  command?: string
}

export type TaskCategory =
  | 'coding'
  | 'debugging'
  | 'feature'
  | 'refactoring'
  | 'testing'
  | 'exploration'
  | 'planning'
  | 'delegation'
  | 'git'
  | 'build/deploy'
  | 'conversation'
  | 'brainstorming'
  | 'general'

export type ClassifiedTurn = ParsedTurn & {
  category: TaskCategory
  subCategory?: string
  retries: number
  hasEdits: boolean
}

export type SessionSourceMetadata = {
  id: string
  label: string
  path: string
  kind: 'claude-config' | 'claude-desktop'
}

export type SessionSummary = {
  sourceId?: number
  isSidechain?: boolean
  sessionId: string
  project: string
  // Canonical checkout path, or `orphan:<provider>` when no directory is known. Group by this so
  // one checkout is one project.
  projectKey?: string
  // Original-case path behind `projectKey`; absent for orphan sessions.
  projectPath?: string
  // As recorded by the provider, before git-worktree canonicalization. Correlates sessions of
  // different tools in one checkout.
  workingDirectory?: string
  // Transcript links are the strongest; the others are deterministic correlations made after all
  // sessions are parsed.
  prAttributionSource?: 'transcript' | 'explicit-reference' | 'working-directory' | 'launcher-prompt'
  source?: SessionSourceMetadata
  // Claude only: type of a subagent session (`Explore`, `general-purpose`, ...).
  agentType?: string
  // Claude only: id of the session that spawned this subagent.
  parentSessionId?: string
  // Claude only: transcript filename without the `agent-` prefix, matching `agentSpawnLinks` keys.
  agentId?: string
  // Claude only, on the parent: subagent id to the `tool_use` id that launched it.
  agentSpawnLinks?: Record<string, string>
  // Claude only, on the parent: spawn `tool_use` id to the PRs active at that turn, computed before
  // date slicing so a child folds correctly when its launching turn is out of range. Empty means no
  // active PR.
  spawnPrSets?: Record<string, string[]>
  // Claude only, on the parent: subagents known to be spawned here whose launching `tool_use` id
  // could not be paired.
  ambiguousSpawnAgentIds?: string[]
  firstTimestamp: string
  lastTimestamp: string
  totalCostUSD: number
  totalSavingsUSD: number
  // Part of `totalCostUSD` priced from estimated tokens.
  totalEstimatedCostUSD?: number
  totalInputTokens: number
  totalOutputTokens: number
  totalReasoningTokens: number
  totalCacheReadTokens: number
  totalCacheWriteTokens: number
  apiCalls: number
  turns: ClassifiedTurn[]
  prLinks?: string[]
  // Refs of the last PR-referencing turn before the range start, so that PR still owns later
  // ref-less turns.
  prRefsAtRangeStart?: string[]
  title?: string
  repoUrl?: string
  // Computed before date slicing, so the by-branch report can tell a session whose in-range turns
  // have no branch from a provider that never records one. Claude only.
  everHadBranch?: boolean
  modelBreakdown: Record<
    string,
    {
      calls: number
      costUSD: number
      tokens: TokenUsage
      savingsUSD: number
      estimatedCostUSD?: number
      sourceModels?: string[]
    }
  >
  toolBreakdown: Record<string, { calls: number }>
  mcpBreakdown: Record<string, { calls: number }>
  bashBreakdown: Record<string, { calls: number }>
  categoryBreakdown: Record<
    TaskCategory,
    { turns: number; costUSD: number; savingsUSD: number; retries: number; editTurns: number; oneShotTurns: number }
  >
  skillBreakdown: Record<
    string,
    { turns: number; costUSD: number; savingsUSD: number; editTurns: number; oneShotTurns: number }
  >
  subagentBreakdown: Record<string, { calls: number; costUSD: number; savingsUSD: number }>
  // MCP tools seen in the session, as `mcp__<server>__<tool>`; built-in tools are excluded. Claude
  // only.
  mcpInventory?: string[]
}

export type ProjectSummary = {
  project: string
  projectPath: string
  sessions: SessionSummary[]
  totalCostUSD: number
  totalSavingsUSD: number
  // Part of `totalCostUSD` priced from estimated tokens.
  totalEstimatedCostUSD?: number
  totalApiCalls: number
  // Part of `totalCostUSD` covered by a subscription proxy (`proxyPaths`). `totalCostUSD` keeps the
  // full API rate, so out-of-pocket is the difference.
  totalProxiedCostUSD: number
  // Claude only: PR-linked parents with no in-range turns but an in-range subagent. Used only to
  // fold subagents by PR; keep them out of `sessions` or they skew counts and averages.
  subagentAnchors?: SessionSummary[]
  repoUrl?: string
}

export type DateRange = {
  start: Date
  end: Date
}

export const CATEGORY_LABELS: Record<TaskCategory, string> = {
  coding: 'Coding',
  debugging: 'Debugging',
  feature: 'Feature Dev',
  refactoring: 'Refactoring',
  testing: 'Testing',
  exploration: 'Exploration',
  planning: 'Planning',
  delegation: 'Delegation',
  git: 'Git Ops',
  'build/deploy': 'Build/Deploy',
  conversation: 'Conversation',
  brainstorming: 'Brainstorming',
  general: 'General',
}
