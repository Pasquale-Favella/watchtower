import { effortLevelsOf } from '@watchtower/shared/agent-efforts'
import type { AgentConfigOption } from '@watchtower/shared/schemas/execution'

import { isEffortConfigOption, isModeConfigOption, type ModelChoice } from './catalog.js'

/** Keeps only explicit selections still offered by the current connection metadata. */
export function configValuesForOptions(
  options: readonly AgentConfigOption[],
  values: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    options.flatMap(option => {
      const value = values[option.id]
      return value !== undefined && option.options.some(choice => choice.id === value) ? [[option.id, value]] : []
    }),
  )
}

/** A valid explicit choice wins, else the agent's reported default. */
export function configValueForOption(option: AgentConfigOption, values: Readonly<Record<string, string>>): string {
  const value = values[option.id]
  return value !== undefined && option.options.some(choice => choice.id === value) ? value : option.currentValue
}

/** Mirrors how the ACP driver applies a Run's `modeId`: to the first option offering it, unless that has a value. */
export function configValuesWithMode(
  options: readonly AgentConfigOption[],
  values: Readonly<Record<string, string>>,
  modeId: string,
): Readonly<Record<string, string>> {
  const option = options.find(
    candidate =>
      (isModeConfigOption(candidate) || isEffortConfigOption(candidate)) &&
      candidate.options.some(choice => choice.id === modeId),
  )
  if (!option || option.options.some(choice => choice.id === values[option.id])) return values
  return { ...values, [option.id]: modeId }
}

/**
 * The options to offer for `modelId`. An agent reports the effort of one model (its default without
 * `reportedModelId`), so another model gets its own levels, and no effort at all while they are unknown.
 */
export function configOptionsForModel(input: {
  readonly options: readonly AgentConfigOption[]
  readonly models: readonly ModelChoice[] | null
  readonly modelId: string
  readonly reportedModelId?: string | undefined
}): AgentConfigOption[] {
  const isReported = input.modelId === (input.reportedModelId ?? '')
  const own = effortLevelsOf(input.models?.find(model => model.id === input.modelId))
  return input.options.flatMap(option => {
    if (!isEffortConfigOption(option)) return [option]
    const levels = own ?? (isReported ? option.options : [])
    if (levels.length === 0) return []
    const reportsCurrent = isReported && levels.some(level => level.id === option.currentValue)
    return [
      {
        ...option,
        currentValue: reportsCurrent ? option.currentValue : '',
        options: levels.map(({ id, label, description }) => ({ id, label, ...(description ? { description } : {}) })),
      },
    ]
  })
}

/** Model effort first, session mode last, other agent options between. */
export function orderedConfigOptions(options: readonly AgentConfigOption[]): readonly AgentConfigOption[] {
  return [...options].sort((left, right) => configOptionOrder(left) - configOptionOrder(right))
}

/** False when config metadata already represents the same choice. */
export function needsNativeChoiceControl(title: 'Effort' | 'Mode', options: readonly AgentConfigOption[]): boolean {
  if (title === 'Effort') return !options.some(isEffortConfigOption)
  return !options.some(isModeConfigOption)
}

function configOptionOrder(option: AgentConfigOption): number {
  if (isEffortConfigOption(option)) return 0
  if (isModeConfigOption(option)) return 2
  return 1
}

/** For a model change: independent agent and mode selections are kept. */
export function withoutModelSpecificConfigValues(
  values: Readonly<Record<string, string>>,
  options: readonly AgentConfigOption[] = [],
): Record<string, string> {
  const effortIds = new Set(options.filter(isEffortConfigOption).map(option => option.id))
  return Object.fromEntries(Object.entries(values).filter(([id]) => !effortIds.has(id)))
}
