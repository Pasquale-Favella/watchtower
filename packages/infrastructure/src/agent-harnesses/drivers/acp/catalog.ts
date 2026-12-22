import type { AvailableCommand, SessionConfigOption } from '@agentclientprotocol/sdk'
import type { AgentSessionContext } from '@watchtower/core/ports/agent-driver'
import type { AgentCapabilities, AgentPromptCatalog } from '@watchtower/shared/schemas/execution'
import { MAX_AGENT_CATALOG_CHOICES } from '@watchtower/shared/schemas/execution'
import * as Schema from 'effect/Schema'

import type { AcpMcpServer } from '../../harnesses/types.js'

const MAX_CATALOG_CHOICES = MAX_AGENT_CATALOG_CHOICES

/** HTTP is preferred, then the stdio bridge; an endpoint the agent can reach through neither is omitted. */
export function sessionMcpServers(context: AgentSessionContext, httpMcpSupported: boolean): AcpMcpServer[] {
  return (context.mcpEndpoints ?? []).flatMap((endpoint): AcpMcpServer[] => {
    if (httpMcpSupported)
      return [
        {
          type: 'http',
          name: endpoint.name,
          url: endpoint.url,
          headers: [{ name: 'Authorization', value: `Bearer ${endpoint.token}` }],
        },
      ]
    if (endpoint.stdio)
      return [
        {
          name: endpoint.name,
          command: endpoint.stdio.command,
          args: [...endpoint.stdio.args],
          env: endpoint.stdio.env.map(({ name, value }) => ({ name, value })),
        },
      ]
    return []
  })
}

export function browserMcpUnavailable(context: AgentSessionContext, httpMcpSupported: boolean): boolean {
  const endpoint = context.mcpEndpoints?.find(item => item.name === 'watchtower-browser')
  return Boolean(endpoint && !httpMcpSupported && !endpoint.stdio)
}

export function orchestratorCapability(
  context: AgentSessionContext,
  httpMcpSupported: boolean,
): AgentCapabilities['delegation'] {
  const endpoint = context.mcpEndpoints?.find(item => item.name === 'watchtower-orchestrator')
  if (endpoint && (httpMcpSupported || endpoint.stdio))
    return capability(
      'supported',
      'driver',
      httpMcpSupported
        ? 'The orchestrator endpoint is attached over HTTP MCP.'
        : 'The orchestrator endpoint is attached through its stdio bridge.',
    )
  return capability('unsupported', 'driver', 'The orchestrator endpoint could not be attached to this ACP session.')
}

const capability = (
  support: AgentCapabilities['submit']['support'],
  source: AgentCapabilities['submit']['evidence'][number]['source'],
  detail: string,
  restrictions: ReadonlyArray<string> = [],
): AgentCapabilities['submit'] => ({
  support,
  restrictions: [...restrictions],
  evidence: [{ source, detail }],
})

export function connectionCapabilities(loadSessionSupported: boolean, images = false): AgentCapabilities {
  return {
    openSession: capability('supported', 'protocol', 'ACP session/new', [
      'One native session per scoped driver connection.',
    ]),
    loadSession: capability(
      loadSessionSupported ? 'supported' : 'unsupported',
      'protocol',
      loadSessionSupported ? 'Agent advertised session/load' : 'Agent did not advertise session/load',
    ),
    submit: capability('supported', 'protocol', 'ACP session/prompt'),
    interrupt: capability('supported', 'protocol', 'ACP session/cancel acknowledges request, not termination'),
    steer: capability('unsupported', 'driver', 'ACP has no standard turn-steering operation'),
    respond: capability('supported', 'protocol', 'ACP tool permission decisions and elicitation form responses', [
      'Persistent permission choices require an explicit user decision.',
    ]),
    reconcile: capability(
      loadSessionSupported ? 'supported' : 'unsupported',
      'protocol',
      loadSessionSupported ? 'session/load replays history during load' : 'History replay requires session/load',
    ),
    models: [],
    modes: [],
    promptContent: { images, files: true },
  }
}

/** Copilot's default persona uses "", which cannot be a catalog choice. */
const isRepresentableChoice = (value: string): boolean => value.trim().length > 0

/** Some agents omit the optional `category`; the id is then the only sign that an option holds the effort. */
const EFFORT_OPTION_ID = /(?:^|[-_ ])(?:effort|thought[-_ ]?level|reasoning)(?:$|[-_ ])/i

export const isEffortOption = (option: Pick<SessionConfigOption, 'id' | 'category'>): boolean =>
  option.category ? option.category === 'thought_level' : EFFORT_OPTION_ID.test(option.id)

const isModelOption = (option: SessionConfigOption): boolean => option.category === 'model'
const isModeOption = (option: SessionConfigOption): boolean => option.category === 'mode'

export const selectsMode = (option: SessionConfigOption): boolean => isModeOption(option) || isEffortOption(option)

export const modelOptionOf = (options: ReadonlyArray<SessionConfigOption>): SessionConfigOption | undefined =>
  options.find(isModelOption)

function configCatalog(options: ReadonlyArray<SessionConfigOption>, matches: (option: SessionConfigOption) => boolean) {
  const choices = options
    .filter(matches)
    .flatMap(option => optionValues(option).flatMap(item => (isRepresentableChoice(item.value) ? [item] : [])))
  // One row per value: agents may list an alias such as Copilot's repeated "auto".
  const seen = new Set<string>()
  return choices.flatMap(item => {
    if (seen.has(item.value)) return []
    seen.add(item.value)
    return [{ id: item.value, label: item.name }]
  })
}

export const HIDDEN_CONFIG_CATEGORIES = new Set(['permission', 'approval', 'access', 'security', 'sandbox'])

function configOptionCatalog(options: ReadonlyArray<SessionConfigOption>) {
  return options
    .filter(option => option.type === 'select')
    .filter(option => option.category !== 'model')
    .filter(option => !HIDDEN_CONFIG_CATEGORIES.has(option.category ?? ''))
    .slice(0, MAX_CATALOG_CHOICES)
    .flatMap(option => {
      if (!isRepresentableChoice(option.id)) return []
      const category = isEffortOption(option) ? 'thought_level' : option.category
      const seen = new Set<string>()
      const choices = optionValues(option)
        .flatMap(item => {
          // The empty value is a selectable default persona in Copilot.
          const hasCatalogValue = isRepresentableChoice(item.value) || item.value === ''
          if (!hasCatalogValue || seen.has(item.value)) return []
          seen.add(item.value)
          return [
            {
              id: item.value,
              label: item.name,
              ...(item.description ? { description: item.description } : {}),
            },
          ]
        })
        .slice(0, MAX_CATALOG_CHOICES)
      if (choices.length === 0) return []
      return [
        {
          id: option.id,
          label: option.name,
          ...(option.description ? { description: option.description } : {}),
          ...(category ? { category } : {}),
          currentValue: option.currentValue,
          options: choices,
        },
      ]
    })
}

export function optionValues(
  option: SessionConfigOption,
): ReadonlyArray<{ readonly value: string; readonly name: string; readonly description?: string | null }> {
  return option.options.flatMap(group => {
    if ('value' in group) return [{ value: group.value, name: group.name, description: group.description }]
    return group.options.map(item => ({ value: item.value, name: item.name, description: item.description }))
  })
}

interface SessionCatalog {
  readonly modes?: AcpSessionModeState | null
  readonly models?: AcpSessionModelState | null
  readonly configOptions?: ReadonlyArray<SessionConfigOption> | null
}

export interface AcpSessionModelState {
  readonly currentModelId: string
  readonly availableModels: ReadonlyArray<{
    readonly modelId: string
    readonly name: string
    readonly description?: string | null
    readonly _meta?: Readonly<Record<string, unknown>> | null
  }>
}

export interface AcpSessionModeState {
  readonly currentModeId: string
  readonly availableModes: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly description?: string | null
    readonly _meta?: Readonly<Record<string, unknown>> | null
  }>
}

const metadataRecordSchema = Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))

const acpModelInfoSchema = Schema.Struct({
  _meta: Schema.optional(metadataRecordSchema),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  modelId: Schema.String,
  name: Schema.String,
})

const acpSessionModelStateSchema = Schema.Struct({
  _meta: Schema.optional(metadataRecordSchema),
  availableModels: Schema.Array(acpModelInfoSchema),
  currentModelId: Schema.String,
})
const decodeAcpSessionModelState = Schema.decodeUnknownOption(acpSessionModelStateSchema)

const acpSessionModeSchema = Schema.Struct({
  _meta: Schema.optional(metadataRecordSchema),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  id: Schema.String,
  name: Schema.String,
})

const acpSessionModeStateSchema = Schema.Struct({
  _meta: Schema.optional(metadataRecordSchema),
  availableModes: Schema.Array(acpSessionModeSchema),
  currentModeId: Schema.String,
})
const decodeAcpSessionModeState = Schema.decodeUnknownOption(acpSessionModeStateSchema)

const acpInitializeMetadataSchema = Schema.Struct({
  modelState: Schema.optional(Schema.Unknown),
  modeState: Schema.optional(Schema.Unknown),
})
const decodeAcpInitializeMetadata = Schema.decodeUnknownOption(acpInitializeMetadataSchema)

const modelEffortSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
})

const modelMetadataSchema = Schema.Struct({
  reasoningEfforts: Schema.optional(Schema.Array(modelEffortSchema)),
})
const decodeModelMetadata = Schema.decodeUnknownOption(modelMetadataSchema)

export function initializeCatalog(metadata: unknown): Pick<SessionCatalog, 'models' | 'modes'> {
  const decoded = decodeAcpInitializeMetadata(metadata)
  if (decoded._tag === 'None') return {}
  const modelState = decodeAcpSessionModelState(decoded.value.modelState)
  const modeState = decodeAcpSessionModeState(decoded.value.modeState)
  return {
    ...(modelState._tag === 'Some' ? { models: modelState.value } : {}),
    ...(modeState._tag === 'Some' ? { modes: modeState.value } : {}),
  }
}

function modelEfforts(metadata: unknown): AgentCapabilities['models'][number]['modes'] | undefined {
  const decoded = decodeModelMetadata(metadata)
  if (decoded._tag === 'None' || decoded.value.reasoningEfforts === undefined) return undefined
  return decoded.value.reasoningEfforts.map(effort => ({
    id: effort.id,
    label: effort.label ?? effort.name ?? effort.id,
  }))
}

export function sessionCapabilities(
  response: SessionCatalog,
): Pick<AgentCapabilities, 'models' | 'modes' | 'configOptions'> {
  const configOptions = response.configOptions ?? []
  const effort = declaredEfforts(configOptions)
  const effortLabels = new Map(effort.map(choice => [choice.id, choice.label]))
  const modelOption = modelOptionOf(configOptions)
  const currentModelId = modelOption?.currentValue ?? response.models?.currentModelId
  const seenModels = new Set<string>()
  const modelState = response.models?.availableModels.flatMap(model => {
    if (!isRepresentableChoice(model.modelId) || seenModels.has(model.modelId)) return []
    seenModels.add(model.modelId)
    const advertisedEfforts = modelEfforts(model._meta)
    // Without an effort option there is no way to set an advertised level.
    const modes = effort.length > 0 ? advertisedEfforts : []
    return [
      {
        id: model.modelId,
        label: model.name,
        ...(model.description ? { description: model.description.slice(0, 256) } : {}),
        ...(advertisedEfforts !== undefined
          ? { modes: (modes ?? []).map(({ id, label }) => ({ id, label: effortLabels.get(id) ?? label })) }
          : {}),
      },
    ]
  })
  const configuredModels = configCatalog(configOptions, isModelOption)
  const modelMetadata = new Map((modelState ?? []).map(model => [model.id, model]))
  const listedModels =
    configuredModels.length > 0
      ? configuredModels.map(model => {
          const advertised = modelMetadata.get(model.id)
          return {
            ...model,
            ...(advertised?.description ? { description: advertised.description } : {}),
            ...(advertised?.modes !== undefined ? { modes: advertised.modes } : {}),
          }
        })
      : (modelState ?? [])
  // The effort option describes the session's current model only; without one, that model has no effort.
  const models = listedModels.map(model =>
    model.id === currentModelId && (effort.length > 0 || modelOption) ? { ...model, modes: effort } : model,
  )
  const configModes = configCatalog(configOptions, isModeOption)
  let modes = response.modes?.availableModes.map(mode => ({ id: mode.id, label: mode.name })) ?? []
  if (configModes.length > 0) modes = configModes
  if (effort.length > 0) modes = effort
  const configurableOptions = configOptionCatalog(configOptions)
  const nativeModes = response.modes?.availableModes ?? []
  if (nativeModes.length > 0 && !configOptions.some(isModeOption)) {
    configurableOptions.push({
      id: 'acp-session-mode',
      label: 'Mode',
      category: 'mode',
      currentValue: response.modes?.currentModeId ?? '',
      options: nativeModes.slice(0, MAX_CATALOG_CHOICES).map(mode => ({ id: mode.id, label: mode.name })),
    })
  }
  // A catalog larger than the renderer contract would fail the whole inspection, so it is trimmed instead.
  return {
    models: models.slice(0, MAX_CATALOG_CHOICES),
    modes: modes.slice(0, MAX_CATALOG_CHOICES),
    configOptions: configurableOptions,
  }
}

export function promptCommands(commands: ReadonlyArray<AvailableCommand>): AgentPromptCatalog['commands'] {
  return commands.slice(0, 256).map(command => ({
    name: command.name,
    description: command.description,
    ...(command.input?.hint ? { inputHint: command.input.hint } : {}),
  }))
}

export type DeclaredEffort = Readonly<{ id: string; label: string }>

export const declaredEfforts = (
  configOptions: ReadonlyArray<SessionConfigOption> | null | undefined,
): DeclaredEffort[] => configCatalog(configOptions ?? [], isEffortOption)

type ModelCatalog = Pick<AgentCapabilities, 'models' | 'modes' | 'configOptions'>

/**
 * `answers` holds the config options the agent returned for each model it was asked about; a model without an answer
 * keeps what the session said. When only other models have an effort, its option is listed without levels.
 */
export function withModelEfforts(
  catalog: ModelCatalog,
  answers: ReadonlyMap<string, ReadonlyArray<SessionConfigOption>>,
): ModelCatalog {
  const configOptions = catalog.configOptions ?? []
  const effortOption = configOptions.some(option => option.category === 'thought_level')
    ? undefined
    : [...answers.values()].flatMap(configOptionCatalog).find(option => option.category === 'thought_level')
  return {
    ...catalog,
    models: catalog.models.map(model => {
      const answer = answers.get(model.id)
      return answer ? { ...model, modes: declaredEfforts(answer) } : model
    }),
    configOptions: effortOption
      ? [...configOptions, { ...effortOption, currentValue: '', options: [] }]
      : configOptions,
  }
}
