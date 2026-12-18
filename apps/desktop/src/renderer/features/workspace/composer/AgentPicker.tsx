import type { AgentAccessMode } from '@watchtower/shared/schemas/execution'
import type {
  WorkspaceConnection,
  WorkspaceConnectionInspection,
} from '@watchtower/shared/schemas/workspace-connections'
import { LoaderCircle } from 'lucide-react'
import { type Ref, useImperativeHandle, useRef, useState } from 'react'

import { Popover, PopoverContent, PopoverTrigger } from '@/renderer/components/ui/popover'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { HarnessIcon } from '@/renderer/features/harnesses/public.js'
import { cn } from '@/renderer/platform/lib/utils'

import type { AccessModeOption } from '../model-picker/access-mode.js'
import { agentSetupState, agentTriggerFallbackLabel } from '../model-picker/agent-setup-state.js'
import {
  connectionEffort,
  effortFor,
  effortTitleFor,
  type ModelChoice,
  modelDisplayName,
} from '../model-picker/catalog.js'
import { composerControlClass } from '../model-picker/composer-control.js'
import {
  configOptionsForModel,
  configValueForOption,
  configValuesForOptions,
  isModelSpecificConfigOption,
} from '../model-picker/config-values.js'
import { connectionIdentity } from '../model-picker/connection-identity.js'
import { useHarnessSettingsView } from '../model-picker/harness-preferences-hooks.js'
import { ModelPickerPanel } from '../model-picker/model-picker-panel.js'
import { PermissionsFooter } from '../model-picker/permissions.js'
import { useAgentChoice } from '../model-picker/use-agent-choice.js'

export interface AgentPickerControl {
  readonly open: (query?: string) => void
  /** Opens the picker with focus on the effort column. */
  readonly openEffort?: () => void
}

export type AgentPickerProps = {
  readonly disabled?: boolean | undefined
  readonly controlRef?: Ref<AgentPickerControl> | undefined
  readonly connections: readonly WorkspaceConnection[]
  readonly connectionId: string
  readonly modelId: string
  readonly modeId: string
  readonly configValues?: Readonly<Record<string, string>>
  /** Parent-held inspection. It wins while it describes the selected connection, since it can carry session facts. */
  readonly inspection?: WorkspaceConnectionInspection | null
  /** Parent-held loading flag. Only shown while no inspection is available for the selected connection. */
  readonly pending?: boolean
  /** Models observed in the Conversation's native session. Used when the agent's catalog is session-scoped. */
  readonly sessionModels?: readonly ModelChoice[]
  /** Set for a Conversation bound to a native session. Other agents are then disabled. */
  readonly lockedConnectionId?: string
  /** Permissions the next message uses. The picker's footer offers them when given. */
  readonly access?: {
    readonly mode: AgentAccessMode
    readonly options: readonly AccessModeOption[]
    readonly onChange: (mode: AgentAccessMode) => void
  }
  readonly onConnectionChange: (id: string) => void
  readonly onModelChange: (id: string) => void
  readonly onModeChange: (id: string) => void
  readonly onConfigValueChange?: (id: string, value: string) => void
  /** Commits a connection and model pick together. Without it the two callbacks above are used in turn. */
  readonly onAgentChange?: (choice: {
    readonly connectionId: string
    readonly modelId: string
    readonly modeId: string
  }) => void
}

function focusEffort(popup: HTMLElement | null) {
  const column = popup?.querySelector('[data-effort-column]')
  const row =
    column?.querySelector<HTMLElement>(
      '[data-effort-row][aria-checked="true"], [data-config-option-row][aria-checked="true"]',
    ) ??
    column?.querySelector<HTMLElement>('[data-config-option-row]') ??
    column?.querySelector<HTMLElement>('[data-effort-row]')
  row?.focus({ preventScroll: true })
  return row != null
}

/** The composer's model picker: one trigger names the model and its effort. Its popover holds the
 *  agent rail, the searchable models, the effort column of the chosen model and the permissions footer. The selected
 *  agent's catalog is inspected as soon as the picker mounts and cached per connection for the session. Remembered
 *  choices and the Conversation's own choice are resolved by `useAgentChoice`, which the parent calls with the same
 *  props, so the parent submits what is shown without the picker writing its resolution back. */
export function AgentPicker(props: AgentPickerProps): React.JSX.Element {
  const { connectionId, onModelChange, onModeChange } = props
  const [open, setOpen] = useState(false)
  const [initialQuery, setInitialQuery] = useState('')
  const openTarget = useRef<'effort' | null>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  useImperativeHandle(
    props.controlRef,
    () => ({
      open: (query = '') => {
        setInitialQuery(query)
        setOpen(true)
      },
      openEffort: () => {
        openTarget.current = 'effort'
        setOpen(true)
      },
    }),
    [],
  )

  const { remembered, selectedConnection, own, catalog, inspection, view, models, resolved } = useAgentChoice({
    connections: props.connections,
    connectionId,
    modelId: props.modelId,
    modeId: props.modeId,
    inspection: props.inspection,
    sessionModels: props.sessionModels,
  })
  const activeCatalog = {
    ...own,
    inspection: catalog,
    pending: own.pending || (props.pending === true && inspection === null),
  }

  const harnessSettings = useHarnessSettingsView()
  const effortOptions = effortFor({ models, connectionEffort: connectionEffort(inspection), modelId: resolved.modelId })
  const baseConfigOptions = inspection?.capabilities.configOptions ?? []
  const selectedModel = models?.find(model => model.id === resolved.modelId)
  const configOptions = configOptionsForModel(baseConfigOptions, selectedModel)
  const configValues = configValuesForOptions(configOptions, props.configValues ?? {})

  function commit(targetConnectionId: string, modelId: string, modeId: string) {
    if (props.lockedConnectionId && targetConnectionId !== props.lockedConnectionId) return
    remembered.remember(targetConnectionId, { modelId, modeId })
    if (props.onAgentChange) {
      props.onAgentChange({ connectionId: targetConnectionId, modelId, modeId })
    } else {
      if (targetConnectionId !== connectionId) props.onConnectionChange(targetConnectionId)
      onModelChange(modelId)
      if (modeId !== '') onModeChange(modeId)
    }
    // A model pick leaves the picker open on the new model's effort levels.
    requestAnimationFrame(() => {
      if (!focusEffort(popupRef.current)) setOpen(false)
    })
  }

  function chooseEffort(modeId: string) {
    remembered.remember(connectionId, { modelId: resolved.modelId, modeId })
    onModeChange(modeId)
  }

  function chooseConfigValue(id: string, value: string): void {
    const rememberedConfigValues = remembered.choiceFor(connectionId)?.configValues ?? {}
    remembered.remember(connectionId, {
      configValues: { ...rememberedConfigValues, ...(props.configValues ?? {}), [id]: value },
    })
    props.onConfigValueChange?.(id, value)
  }

  function changePreviewMode(targetConnectionId: string, modeId: string): void {
    if (targetConnectionId === connectionId) {
      chooseEffort(modeId)
      return
    }
    remembered.remember(targetConnectionId, { modeId })
  }

  function changePreviewConfigValue(targetConnectionId: string, id: string, value: string): void {
    if (targetConnectionId === connectionId) {
      chooseConfigValue(id, value)
      return
    }
    const rememberedConfigValues = remembered.choiceFor(targetConnectionId)?.configValues ?? {}
    remembered.remember(targetConnectionId, { configValues: { ...rememberedConfigValues, [id]: value } })
  }

  const listed = view.kind === 'listed' || view.kind === 'session' ? view.models : []
  const modelName = modelDisplayName(resolved.modelId, listed)
  const effortTitle = effortTitleFor(effortOptions)
  const effortLabel = resolved.modeId
    ? (effortOptions?.find(option => option.id === resolved.modeId)?.label ?? resolved.modeId)
    : null
  const effortConfig = configOptions.find(option => isModelSpecificConfigOption(option.id, configOptions))
  const effortValue = effortConfig ? configValueForOption(effortConfig, configValues) : null
  let triggerEffort = effortTitle === 'Effort' ? effortLabel : null
  if (effortConfig) {
    triggerEffort = effortConfig.options.find(option => option.id === effortValue)?.label ?? effortValue
  }
  const setupState = agentSetupState({
    connectionCount: props.connections.length,
    settings: harnessSettings,
    selectionUnavailable: connectionId !== '' && !selectedConnection,
    locked: props.lockedConnectionId !== undefined,
  })
  // A locked connection that disappeared (disabled in Settings, uninstalled) reads as unavailable, not as a blank pick.
  const triggerLabel = selectedConnection ? modelName : agentTriggerFallbackLabel(setupState)
  const identity = selectedConnection ? connectionIdentity(harnessSettings, selectedConnection) : null
  const triggerTitle = selectedConnection
    ? [identity?.label, modelName, triggerEffort].filter(Boolean).join(' · ')
    : triggerLabel

  return (
    <Popover
      open={open}
      onOpenChange={value => {
        if (value) setInitialQuery('')
        setOpen(value)
      }}
      onOpenChangeComplete={isOpen => {
        if (isOpen && openTarget.current === 'effort') focusEffort(popupRef.current)
        openTarget.current = null
      }}
    >
      <TextTooltip
        label={triggerTitle}
        trigger={
          <PopoverTrigger
            data-slot="composer-agent-picker"
            aria-label="Agent and model"
            disabled={props.disabled}
            className={composerControlClass('max-w-64 min-w-0 shrink justify-start')}
          >
            {selectedConnection && (
              <span
                className="inline-flex shrink-0"
                {...(identity?.accentColor ? { style: { color: identity.accentColor } } : {})}
              >
                <HarnessIcon kind={selectedConnection.harnessKind} className="size-4 shrink-0" />
              </span>
            )}
            <span className="min-w-0 truncate">{triggerLabel}</span>
            {selectedConnection && triggerEffort && (
              <span className="text-muted-foreground max-w-24 shrink-0 truncate font-normal">{triggerEffort}</span>
            )}
            {selectedConnection && activeCatalog.pending && (
              <LoaderCircle aria-hidden className={cn('text-muted-foreground size-3 shrink-0 animate-spin')} />
            )}
          </PopoverTrigger>
        }
      />
      <PopoverContent
        ref={popupRef}
        side="top"
        align="start"
        sideOffset={8}
        initialFocus={() =>
          searchRef.current ??
          popupRef.current?.querySelector<HTMLButtonElement>('[data-rail-item]') ??
          popupRef.current
        }
        className="w-[556px] max-w-[calc(100vw-2rem)] gap-0 overflow-hidden p-0"
        aria-label="Choose agent and model"
      >
        <ModelPickerPanel
          initialQuery={initialQuery}
          connections={props.connections}
          activeConnectionId={connectionId}
          activeCatalog={activeCatalog}
          activeChoice={resolved}
          sessionModels={props.sessionModels}
          lockedConnectionId={props.lockedConnectionId}
          rememberedFor={remembered.choiceFor}
          onCommit={commit}
          configValues={props.configValues ?? {}}
          onModeChange={changePreviewMode}
          onConfigValueChange={changePreviewConfigValue}
          onClose={() => setOpen(false)}
          searchRef={searchRef}
          footer={props.access ? <PermissionsFooter {...props.access} /> : undefined}
        />
      </PopoverContent>
    </Popover>
  )
}
