import type { WorkspaceConnectionInspection } from '@watchtower/shared/schemas/workspace-connections'

import {
  type CatalogView,
  connectionEffort,
  effortFor,
  effortTitleFor,
  isEffortConfigOption,
  knownModels,
} from './catalog.js'
import { ConfigOptionsColumn } from './config-options-column.js'
import { configOptionsForModel, configValuesForOptions, needsNativeChoiceControl } from './config-values.js'
import { EffortColumn } from './effort-column.js'

export function PreviewOptionsColumn({
  view,
  inspection,
  modelId,
  modeId,
  reportedModelId,
  configValues,
  onModeChange,
  onConfigValueChange,
  onLeave,
}: {
  readonly view: CatalogView
  readonly inspection: WorkspaceConnectionInspection | null
  readonly modelId: string
  readonly modeId: string
  readonly reportedModelId: string | undefined
  readonly configValues: Readonly<Record<string, string>>
  readonly onModeChange: (modeId: string) => void
  readonly onConfigValueChange: (id: string, value: string) => void
  readonly onLeave: () => void
}): React.JSX.Element {
  const models = knownModels(view)
  const connectionModes = connectionEffort(inspection)
  const effortOptions = effortFor({ models, connectionEffort: connectionModes, modelId })
  const model = models?.find(candidate => candidate.id === modelId)
  const modelLabel = model?.label ?? (modelId || 'Default model')
  const declaredOptions = inspection?.capabilities.configOptions ?? []
  const configOptions = configOptionsForModel({
    options: declaredOptions,
    models,
    modelId,
    reportedModelId,
  })
  const effortTitle = effortTitleFor(modelId, configOptions)
  const effortUnknown =
    effortOptions === null && declaredOptions.some(isEffortConfigOption) && !configOptions.some(isEffortConfigOption)
  const validConfigValues = configValuesForOptions(configOptions, configValues)

  if (configOptions.length > 0) {
    return (
      <ConfigOptionsColumn
        options={configOptions}
        values={validConfigValues}
        effort={
          effortOptions?.length && needsNativeChoiceControl(effortTitle, configOptions)
            ? { title: effortTitle, modelLabel, options: effortOptions, value: modeId, onPick: onModeChange }
            : undefined
        }
        effortUnknown={effortUnknown}
        onPick={onConfigValueChange}
        onLeave={onLeave}
      />
    )
  }

  return (
    <EffortColumn
      title={effortTitle}
      modelLabel={modelLabel}
      options={effortOptions}
      value={modeId}
      onPick={onModeChange}
      onLeave={onLeave}
    />
  )
}
