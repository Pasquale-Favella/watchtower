import type { AgentChoice } from './agent-preferences.js'
import { type EffortChoice, effortFor, type ModelChoice } from './catalog.js'

export const AGENT_DEFAULT: AgentChoice = { modelId: '', modeId: '' }

export type AgentChoiceSource = 'conversation' | 'remembered' | 'default'

export interface ResolvedAgentChoice {
  readonly choice: AgentChoice
  readonly source: AgentChoiceSource
}

export interface AgentChoiceInput {
  readonly conversation: AgentChoice
  readonly choiceMade?: boolean | undefined
  readonly ranModelId?: string | undefined
  readonly remembered: AgentChoice | undefined
  /** Null while its catalog is unknown. */
  readonly models: readonly ModelChoice[] | null
  /** Null while unknown. */
  readonly connectionEffort: readonly EffortChoice[] | null
}

function hasChoice(choice: AgentChoice): boolean {
  return choice.modelId !== '' || choice.modeId !== ''
}

/**
 * The Conversation's choice, then the remembered one, then the agent default. A blank pair means the agent default once
 * `choiceMade` is set, and no choice before. A model missing from a known catalog falls back to the default unless the
 * Conversation ran with it, and an effort it does not offer is dropped; unknown catalogs change nothing.
 */
export function resolveAgentChoice(input: AgentChoiceInput): ResolvedAgentChoice {
  if (input.choiceMade || hasChoice(input.conversation)) return validated(input, 'conversation', input.conversation)
  if (input.remembered && hasChoice(input.remembered)) return validated(input, 'remembered', input.remembered)
  return { choice: AGENT_DEFAULT, source: 'default' }
}

/** An inactive preview keeps its effort when the chosen model offers it; a change of the active model resets it. */
export function modeForModelCommit(input: {
  readonly previewIsActive: boolean
  readonly modelId: string
  readonly modeId: string
  readonly models: readonly ModelChoice[] | null
  readonly connectionEffort: readonly EffortChoice[] | null
}): string {
  if (input.previewIsActive) return ''
  return resolveAgentChoice({
    conversation: { modelId: input.modelId, modeId: input.modeId },
    remembered: undefined,
    models: input.models,
    connectionEffort: input.connectionEffort,
  }).choice.modeId
}

function validated(
  input: AgentChoiceInput,
  source: 'conversation' | 'remembered',
  candidate: AgentChoice,
): ResolvedAgentChoice {
  const accepted =
    candidate.modelId === '' ||
    candidate.modelId === input.ranModelId ||
    !input.models ||
    input.models.some(model => model.id === candidate.modelId)
  if (!accepted) {
    return { choice: AGENT_DEFAULT, source: 'default' }
  }
  const offered = effortFor({
    models: input.models,
    connectionEffort: input.connectionEffort,
    modelId: candidate.modelId,
  })
  const offersMode = offered === null || offered.some(effort => effort.id === candidate.modeId)
  const modeId = candidate.modeId !== '' && !offersMode ? '' : candidate.modeId
  return { choice: { modelId: candidate.modelId, modeId }, source }
}
