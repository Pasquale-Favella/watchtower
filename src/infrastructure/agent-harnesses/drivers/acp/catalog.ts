import type { AvailableCommand, SessionConfigOption } from '@agentclientprotocol/sdk'
import * as Schema from 'effect/Schema'

import type { AgentSessionContext } from '@/core/ports/agent-driver.js'
import type { AcpMcpServer } from '@/infrastructure/agent-harnesses/harnesses/types.js'
import type { AgentCapabilities, AgentPromptCatalog } from '@/shared/schemas/execution.js'
import { MAX_AGENT_CATALOG_CHOICES } from '@/shared/schemas/execution.js'

/**
 * Capability and catalog translation for the ACP driver: what a connection and a session advertise (models, modes,
 * config options, commands, MCP servers) mapped to the driver's capability contract. Pure functions only.
 */

const MAX_CATALOG_CHOICES = MAX_AGENT_CATALOG_CHOICES

/**
 * One MCP server entry per loopback endpoint. HTTP is used when the agent advertises it; otherwise an endpoint with a
 * stdio bridge is launched as a stdio server. An endpoint with neither path is omitted.
 */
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

/** True when the browser endpoint exists but this agent can receive it through neither HTTP nor its stdio bridge. */
export function browserMcpUnavailable(context: AgentSessionContext, httpMcpSupported: boolean): boolean {
  const endpoint = context.mcpEndpoints?.find(item => item.name === 'watchtower-browser')
  return Boolean(endpoint && !httpMcpSupported && !endpoint.stdio)
}

/** The orchestrator is available on ACP through HTTP or its stdio bridge; either path is enough to delegate. */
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

/** A blank native value (Copilot's default persona uses "") cannot be a catalog choice, so it is dropped. */
const isRepresentableChoice = (value: string): boolean => value.trim().length > 0

function configCatalog(options: ReadonlyArray<SessionConfigOption>, category: string) {
  const choices = options
    .filter(option => option.category === category)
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
      const seen = new Set<string>()
      const choices = optionValues(option)
        .flatMap(item => {
          // ACP can use the empty value for a selectable default persona, as Copilot does.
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
          ...(option.category ? { category: option.category } : {}),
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
const decodeUnknownOptionAcpSessionModelState = Schema.decodeUnknownOption(acpSessionModelStateSchema)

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
const decodeUnknownOptionAcpSessionModeState = Schema.decodeUnknownOption(acpSessionModeStateSchema)

const acpInitializeMetadataSchema = Schema.Struct({
  modelState: Schema.optional(Schema.Unknown),
  modeState: Schema.optional(Schema.Unknown),
})
const decodeUnknownOptionAcpInitializeMetadata = Schema.decodeUnknownOption(acpInitializeMetadataSchema)

const modelEffortSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
})

const modelMetadataSchema = Schema.Struct({
  reasoningEfforts: Schema.optional(Schema.Array(modelEffortSchema)),
})
const decodeUnknownOptionModelMetadata = Schema.decodeUnknownOption(modelMetadataSchema)

export function initializeCatalog(metadata: unknown): Pick<SessionCatalog, 'models' | 'modes'> {
  const decoded = decodeUnknownOptionAcpInitializeMetadata(metadata)
  if (decoded._tag === 'None') return {}
  const modelState = decodeUnknownOptionAcpSessionModelState(decoded.value.modelState)
  const modeState = decodeUnknownOptionAcpSessionModeState(decoded.value.modeState)
  return {
    ...(modelState._tag === 'Some' ? { models: modelState.value } : {}),
    ...(modeState._tag === 'Some' ? { modes: modeState.value } : {}),
  }
}

function modelEfforts(metadata: unknown): AgentCapabilities['models'][number]['modes'] | undefined {
  const decoded = decodeUnknownOptionModelMetadata(metadata)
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
  const effort = configCatalog(configOptions, 'thought_level').filter(choice => choice.id !== 'default')
  const executableEfforts = new Map(effort.map(choice => [choice.id, choice.label]))
  const seenModels = new Set<string>()
  const modelState = response.models?.availableModels.flatMap(model => {
    if (!isRepresentableChoice(model.modelId) || seenModels.has(model.modelId)) return []
    seenModels.add(model.modelId)
    const advertisedEfforts = modelEfforts(model._meta)
    const modes = advertisedEfforts?.flatMap(choice => {
      const label = executableEfforts.get(choice.id)
      return label ? [{ id: choice.id, label }] : []
    })
    return [
      {
        id: model.modelId,
        label: model.name,
        ...(model.description ? { description: model.description.slice(0, 256) } : {}),
        ...(advertisedEfforts !== undefined ? { modes: modes ?? [] } : {}),
      },
    ]
  })
  const configuredModels = configCatalog(configOptions, 'model')
  const modelMetadata = new Map((modelState ?? []).map(model => [model.id, model]))
  const models =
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
  // Reasoning effort is the run choice offered first; OpenCode reports it as a thought level. Agents
  // without one keep their session modes.
  // OpenCode lists its own "default" level; the picker's blank choice already means the agent default.
  const configModes = configCatalog(configOptions, 'mode')
  let modes = response.modes?.availableModes.map(mode => ({ id: mode.id, label: mode.name })) ?? []
  if (configModes.length > 0) modes = configModes
  if (effort.length > 0) modes = effort
  const configurableOptions = configOptionCatalog(configOptions)
  const nativeModes = response.modes?.availableModes ?? []
  if (nativeModes.length > 0 && !configOptions.some(option => option.category === 'mode')) {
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
): DeclaredEffort[] => configCatalog(configOptions ?? [], 'thought_level').filter(choice => choice.id !== 'default')

/** Config option categories a Run's mode ID may select. */
export const SELECTABLE_MODE_CATEGORIES: ReadonlyArray<string> = ['mode', 'thought_level']

/** A config id that names a reasoning effort, which agents publish per model. */
export const MODEL_EFFORT_CONFIG_ID = /(?:^|[-_ ])(?:effort|thought[-_ ]?level|reasoning)(?:$|[-_ ])/i
