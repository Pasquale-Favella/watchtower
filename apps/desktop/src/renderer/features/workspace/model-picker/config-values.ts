import type { AgentConfigOption } from '@watchtower/shared/schemas/execution'

import type { ModelChoice } from './catalog.js'

export function isModelSpecificConfigOption(optionId: string, options: readonly AgentConfigOption[]): boolean {
  const option = options.find(candidate => candidate.id === optionId)
  const name = `${optionId} ${option?.label ?? ''}`.toLowerCase()
  return (
    option?.category === 'thought_level' || /thought[-_ ]?level|reasoning[-_ ]?effort|(?:^|\W)effort(?:$|\W)/.test(name)
  )
}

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
      (candidate.category === 'mode' || candidate.category === 'thought_level') &&
      candidate.options.some(choice => choice.id === modeId),
  )
  if (!option || option.options.some(choice => choice.id === values[option.id])) return values
  return { ...values, [option.id]: modeId }
}

/** An agent reports the effort of one model (its default without `reportedModelId`); for any other it is unknown. */
export function shownConfigOptions(input: {
  readonly options: readonly AgentConfigOption[]
  readonly models: readonly ModelChoice[] | null
  readonly modelId: string
  readonly reportedModelId?: string | undefined
}): readonly AgentConfigOption[] {
  const options = configOptionsForModel(
    input.options,
    input.models?.find(model => model.id === input.modelId),
  )
  if (input.modelId === (input.reportedModelId ?? '')) return options
  return options.map(option =>
    isModelSpecificConfigOption(option.id, options) ? { ...option, currentValue: '' } : option,
  )
}

/** Uses model-reported effort levels when known and keeps independent agent and mode options. */
export function configOptionsForModel(
  options: readonly AgentConfigOption[],
  model: Pick<ModelChoice, 'modes'> | undefined,
): AgentConfigOption[] {
  const modes = model?.modes
  if (modes === undefined) return [...options]

  return options.flatMap(option => {
    if (!isModelSpecificConfigOption(option.id, [option])) return [option]
    if (modes.length === 0) return []

    const modelModes = modes.map(mode => ({
      id: mode.id,
      label: mode.label,
      ...(mode.description ? { description: mode.description } : {}),
    }))
    const currentValue = modelModes.some(mode => mode.id === option.currentValue) ? option.currentValue : ''
    return [{ ...option, currentValue, options: modelModes }]
  })
}

/** Model effort first, session mode last, other agent options between. */
export function orderedConfigOptions(options: readonly AgentConfigOption[]): readonly AgentConfigOption[] {
  return [...options].sort((left, right) => configOptionOrder(left) - configOptionOrder(right))
}

/** False when config metadata already represents the same choice. */
export function needsNativeChoiceControl(title: 'Effort' | 'Mode', options: readonly AgentConfigOption[]): boolean {
  if (title === 'Effort') return !options.some(option => isModelSpecificConfigOption(option.id, options))
  return !options.some(isModeConfigOption)
}

function isModeConfigOption(option: AgentConfigOption): boolean {
  return option.category === 'mode' || option.id === 'acp-session-mode' || /^mode$/i.test(option.label)
}

function configOptionOrder(option: AgentConfigOption): number {
  if (isModelSpecificConfigOption(option.id, [option])) return 0
  if (isModeConfigOption(option)) return 2
  return 1
}

/** For a model change: independent agent and mode selections are kept. */
export function withoutModelSpecificConfigValues(
  values: Readonly<Record<string, string>>,
  options: readonly AgentConfigOption[] = [],
): Record<string, string> {
  return Object.fromEntries(Object.entries(values).filter(([id]) => !isModelSpecificConfigOption(id, options)))
}
