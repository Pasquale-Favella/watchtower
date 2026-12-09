import * as Schema from 'effect/Schema'

import type { AgentSessionContext } from '@/core/ports/agent-driver.js'
import { isClaudeOrchestratorTool } from '@/infrastructure/agent-harnesses/orchestration.js'
import type { AgentRequest, AgentToolMetadata } from '@/shared/schemas/execution.js'
import type { AgentRunId } from '@/shared/schemas/workspace.js'

/**
 * Protocol translation for the Claude Agent SDK driver: pure mappings from SDK tool calls and permission prompts to
 * driver events, request cards and tool metadata. The SDK query, its input queue and run state stay in driver.ts.
 */

const MAX_TOOL_TEXT_BYTES = 8192

export const askUserQuestionSchema = Schema.Struct({
  questions: Schema.Array(
    Schema.Struct({
      question: Schema.String,
      header: Schema.optional(Schema.String),
      options: Schema.Array(Schema.Struct({ label: Schema.String, description: Schema.optional(Schema.String) })).pipe(
        Schema.check(Schema.isMinLength(2), Schema.isMaxLength(4)),
      ),
      multiSelect: Schema.Boolean,
    }),
  ).pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(4))),
})

export type ParsedAskUserQuestion = Schema.Schema.Type<typeof askUserQuestionSchema>

export const boundedText = (text: string, byteLimit = MAX_TOOL_TEXT_BYTES): string => {
  const encoder = new TextEncoder()
  if (encoder.encode(text).byteLength <= byteLimit) return text
  let end = Math.min(text.length, byteLimit)
  while (encoder.encode(text.slice(0, end)).byteLength > byteLimit - 32) end -= Math.max(1, Math.floor(end / 8))
  return `${text.slice(0, end)}… [truncated]`
}

function boundedEventField(text: string, byteLimit: number): string {
  let bounded = boundedText(text, byteLimit)
  while (new TextEncoder().encode(JSON.stringify(bounded)).byteLength > byteLimit)
    bounded = `${bounded.slice(0, Math.floor(bounded.length * 0.8))}… [truncated]`
  return bounded
}

export const encodeToolInput = (input: unknown, byteLimit = MAX_TOOL_TEXT_BYTES): string | undefined => {
  try {
    const encoded = JSON.stringify(input)
    return encoded === undefined ? undefined : boundedText(encoded, byteLimit)
  } catch {
    return undefined
  }
}

const toolInputDetailsSchema = Schema.Struct({
  command: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  model: Schema.optional(Schema.NullOr(Schema.String)),
  subagent_type: Schema.optional(Schema.NullOr(Schema.String)),
  file_path: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
  pattern: Schema.optional(Schema.String),
  query: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
})

const toolOutputDetailsSchema = Schema.Struct({
  stdout: Schema.optional(Schema.String),
  stderr: Schema.optional(Schema.String),
  exitCode: Schema.optional(Schema.Number.check(Schema.isInt())),
  exit_code: Schema.optional(Schema.Number.check(Schema.isInt())),
  durationMs: Schema.optional(Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0))),
  duration_ms: Schema.optional(Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0))),
  filePath: Schema.optional(Schema.String),
  type: Schema.optional(Schema.String),
  staged: Schema.optional(Schema.Boolean),
  structuredPatch: Schema.optional(
    Schema.Array(
      Schema.Struct({
        oldStart: Schema.Number.check(Schema.isInt()),
        oldLines: Schema.Number.check(Schema.isInt()),
        newStart: Schema.Number.check(Schema.isInt()),
        newLines: Schema.Number.check(Schema.isInt()),
        lines: Schema.Array(Schema.String),
      }),
    ),
  ),
  gitDiff: Schema.optional(Schema.Struct({ filename: Schema.String, status: Schema.String, patch: Schema.String })),
})

export function toolOutputDetails(value: unknown): { readonly metadata: AgentToolMetadata; readonly output?: string } {
  const decoded = Schema.decodeUnknownOption(toolOutputDetailsSchema)(value)
  if (decoded._tag !== 'Some') return { metadata: {} }
  const result = decoded.value
  const metadata: AgentToolMetadata = {
    ...(result.exitCode !== undefined || result.exit_code !== undefined
      ? { exitCode: result.exitCode ?? result.exit_code }
      : {}),
    ...(result.durationMs !== undefined || result.duration_ms !== undefined
      ? { durationMs: result.durationMs ?? result.duration_ms }
      : {}),
  }
  const path = result.filePath ?? result.gitDiff?.filename
  if (path && !result.staged) {
    let patch = result.gitDiff?.patch
    if (patch === undefined && result.structuredPatch?.length)
      patch = result.structuredPatch
        .map(
          part =>
            `@@ -${part.oldStart},${part.oldLines} +${part.newStart},${part.newLines} @@\n${part.lines.join('\n')}`,
        )
        .join('\n')
    if (patch !== undefined) {
      const displayPath = boundedEventField(path, 1024)
      const changes: NonNullable<AgentToolMetadata['changes']> = [
        {
          path: displayPath,
          kind: result.type === 'create' || result.gitDiff?.status === 'added' ? 'add' : 'update',
          diff: boundedEventField(patch, 6000),
        },
      ]
      return { metadata: { ...metadata, changes, paths: [displayPath] } }
    }
  }
  const output = [result.stdout, result.stderr]
    .filter((part): part is string => part !== undefined && part.length > 0)
    .join('\n')
  return { metadata, ...(result.stdout !== undefined || result.stderr !== undefined ? { output } : {}) }
}

export function toolMetadata(name: string, input: unknown): AgentToolMetadata {
  const decoded = Schema.decodeUnknownOption(toolInputDetailsSchema)(input)
  const details = decoded._tag === 'Some' ? decoded.value : undefined
  const categories: Readonly<Record<string, AgentToolMetadata['category']>> = {
    Bash: 'command',
    Read: 'fileRead',
    Edit: 'fileWrite',
    MultiEdit: 'fileWrite',
    Write: 'fileWrite',
    Glob: 'search',
    Grep: 'search',
    WebSearch: 'web',
    WebFetch: 'web',
    Task: 'subagent',
    Agent: 'subagent',
  }
  let result: AgentToolMetadata = {
    category: isClaudeOrchestratorTool(name)
      ? 'delegation'
      : name.startsWith('mcp__')
        ? 'mcp'
        : (categories[name] ?? 'other'),
  }
  function add(fields: AgentToolMetadata): void {
    const next = { ...result, ...fields }
    if (new TextEncoder().encode(JSON.stringify(next)).byteLength <= 6000) result = next
  }
  if (details?.command) add({ command: boundedText(details.command, 2048) })
  if (details?.cwd) add({ cwd: boundedText(details.cwd, 1024) })
  const path = details?.file_path ?? details?.path
  if (path) add({ paths: [boundedText(path, 1024)] })
  if (details?.url) add({ url: boundedText(details.url, 2048) })
  const description = details?.description ?? details?.subagent_type ?? details?.pattern ?? details?.query
  if (description) add({ description: boundedText(description, 2048) })
  if (result.category === 'subagent')
    add({
      delegate: {
        action: name,
        ...(details?.model ? { model: boundedText(details.model, 128) } : {}),
        children: [],
      },
    })
  return result
}

export const questionRequest = (
  input: ParsedAskUserQuestion,
  requestId: string,
  runId: AgentRunId,
  sessionId: AgentSessionContext['sessionId'],
  generation: number,
  nativeRequestId: string,
  toolCallId: string,
  toolInput: unknown,
): AgentRequest => {
  const questions = input.questions.map((question, questionIndex) => ({
    id: `q${questionIndex}`,
    prompt: question.question,
    ...(question.header ? { header: question.header } : {}),
    allowCustomAnswer: true,
    multiSelect: question.multiSelect,
    options: question.options.map((option, optionIndex) => ({
      id: `q${questionIndex}-o${optionIndex}`,
      label: option.label,
      ...(option.description ? { description: option.description } : {}),
    })),
  }))
  return {
    requestId,
    runId,
    sessionId,
    generation,
    kind: 'question',
    cancelDecision: { kind: 'cancel' },
    prompt: questions.map(({ prompt }) => prompt).join('\n'),
    questions,
    toolCallId,
    tool: toolMetadata('AskUserQuestion', toolInput),
    nativeRequestId,
  }
}

/**
 * Approval choices as the Claude Code client presents them: Approve and Decline primary, the session-wide
 * grant and Cancel behind the extra-options menu. Claude withholds a standing grant for some requests
 * (`suppressAlwaysAllowRule`), and then the only choices are Approve and Decline.
 */
export const makeAskRequest = (
  toolName: string,
  prompt: string,
  requestId: string,
  runId: AgentRunId,
  sessionId: AgentSessionContext['sessionId'],
  generation: number,
  nativeRequestId: string,
  toolCallId: string,
  toolInput: unknown,
  allowSession: boolean,
): AgentRequest => ({
  requestId,
  runId,
  sessionId,
  generation,
  kind: 'approval',
  prompt,
  toolCallId,
  tool: toolMetadata(toolName, toolInput),
  options: [
    {
      id: 'allow-once',
      label: 'Approve',
      scope: 'once',
      kind: 'allow',
      decision: { kind: 'approve', optionId: 'allow-once' },
    },
    ...(allowSession
      ? [
          {
            id: 'allow-session',
            label: 'Always allow this session',
            scope: 'session' as const,
            kind: 'allowAlways' as const,
            decision: { kind: 'approve' as const, optionId: 'allow-session' },
          },
        ]
      : []),
    { id: 'deny-once', label: 'Decline', scope: 'once', kind: 'deny', decision: { kind: 'deny' } },
    { id: 'cancel', label: 'Cancel', scope: 'once', kind: 'other', decision: { kind: 'cancel' } },
  ],
  questions: [],
  nativeRequestId,
})
