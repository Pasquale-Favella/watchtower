import type { ModelInfo } from '@anthropic-ai/claude-agent-sdk'
import type { AgentCapabilities } from '@watchtower/shared/schemas/execution'

import { effortLabel } from '../effort-label.js'

type ModelChoice = AgentCapabilities['models'][number]

const hasVersion = (text: string) => /\d/.test(text)

const declaresEffort = (model: ModelInfo): boolean =>
  model.supportsEffort !== undefined || model.supportedEffortLevels !== undefined

/** The CLI leaves the effort fields out of a model without effort, so their absence says so only if another has them. */
function claudeEffortLevels(model: ModelInfo, listDeclaresEffort: boolean): readonly string[] | undefined {
  if (model.supportsEffort === false) return []
  if (model.supportedEffortLevels) return model.supportedEffortLevels
  return listDeclaresEffort && !declaresEffort(model) ? [] : undefined
}

/**
 * The CLI sometimes reports a bare name ("Sonnet") with the version only in the description ("Sonnet 5 · Efficient
 * for routine tasks").
 */
export function claudeModelChoice(model: ModelInfo, listDeclaresEffort = declaresEffort(model)): ModelChoice {
  const [head = '', ...rest] = model.description.split(' · ')
  const describedName = hasVersion(head) && rest.length > 0 ? head.trim() : undefined
  const detail = (describedName ? rest.join(' · ') : model.description).trim()
  const displayName = model.displayName || model.value
  let label = displayName
  if (model.value === 'default' && describedName) label = `Default (${describedName})`
  else if (!hasVersion(displayName) && describedName) label = describedName
  const levels = claudeEffortLevels(model, listDeclaresEffort)
  return {
    id: model.value,
    label,
    ...(detail ? { description: detail } : {}),
    ...(levels ? { modes: levels.map(level => ({ id: level, label: effortLabel(level) })) } : {}),
  }
}

/** The CLI's `default` row points at its own default model; the picker already offers a blank "Default" choice. */
export function claudeModelChoices(models: readonly ModelInfo[], limit: number): ModelChoice[] {
  const byId = new Map<string, ModelChoice>()
  const listDeclaresEffort = models.some(declaresEffort)
  for (const model of models) {
    if (model.value.trim() === '' || model.value === 'default') continue
    const choice = claudeModelChoice(model, listDeclaresEffort)
    const existing = byId.get(choice.id)
    if (!existing || (!hasVersion(existing.label) && hasVersion(choice.label))) byId.set(choice.id, choice)
  }
  return [...byId.values()].slice(0, limit)
}
