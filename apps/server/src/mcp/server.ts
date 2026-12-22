import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  ErrorCode,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { LedgerUnavailable } from '@watchtower/shared/schemas/ledger-status'
import * as Schema from 'effect/Schema'

import { buildLedgerPrompts } from './prompts.js'
import type { LedgerMcpQueries } from './query-api.js'
import { buildLedgerResources } from './resources.js'
import { buildLedgerTools, LedgerToolInputError } from './tools.js'

export function createLedgerMcpServer(queries: LedgerMcpQueries, signal?: AbortSignal): Server {
  const server = new Server(
    { name: 'watchtower-ledger', version: '0.1.0' },
    { capabilities: { tools: {}, resources: {}, prompts: {} } },
  )
  const tools = buildLedgerTools(queries, signal)
  const resources = buildLedgerResources(queries, signal)
  const prompts = buildLedgerPrompts()

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: tools.map(tool => {
      const inputSchema = Schema.toStandardJSONSchemaV1(tool.inputSchema)['~standard'].jsonSchema.input({
        target: 'draft-2020-12',
      })
      return {
        name: tool.name,
        description: tool.description,
        // The MCP Tool type requires the object marker, and every input is a Struct.
        inputSchema: { ...inputSchema, type: 'object' },
      }
    }),
  }))

  server.setRequestHandler(CallToolRequestSchema, async request => {
    const tool = tools.find(definition => definition.name === request.params.name)
    if (!tool) {
      return { content: [{ type: 'text', text: `Unknown tool: ${request.params.name}` }], isError: true }
    }
    try {
      const result = await tool.run(request.params.arguments ?? {})
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
    } catch (error) {
      return {
        content: [{ type: 'text', text: toolErrorMessage(error) }],
        isError: true,
      }
    }
  })

  server.setRequestHandler(ListResourcesRequestSchema, () => ({
    resources: resources.map(({ name, uri, title, description, mimeType }) => ({
      name,
      uri,
      title,
      description,
      mimeType,
    })),
  }))

  server.setRequestHandler(ReadResourceRequestSchema, async request => {
    const resource = resources.find(definition => definition.uri === request.params.uri)
    // The SDK's error type keeps this a JSON-RPC InvalidParams.
    if (!resource) throw new McpError(ErrorCode.InvalidParams, `Resource ${request.params.uri} not found`)
    try {
      return {
        contents: [{ uri: resource.uri, mimeType: resource.mimeType, text: await resource.read() }],
      }
    } catch (error) {
      const unavailable = ledgerUnavailableOf(error)
      // Database and filesystem details must not reach the client.
      throw new McpError(
        ErrorCode.InternalError,
        unavailable ? ledgerUnavailableToolMessage(unavailable) : 'Ledger resource query failed',
      )
    }
  })

  server.setRequestHandler(ListPromptsRequestSchema, () => ({
    prompts: prompts.map(({ name, title, description }) => ({ name, title, description, arguments: [] })),
  }))

  server.setRequestHandler(GetPromptRequestSchema, request => {
    const prompt = prompts.find(definition => definition.name === request.params.name)
    // The SDK's error type keeps this a JSON-RPC InvalidParams.
    if (!prompt) throw new McpError(ErrorCode.InvalidParams, `Prompt ${request.params.name} not found`)
    return {
      messages: [{ role: 'user', content: { type: 'text', text: prompt.render() } }],
    }
  })

  return server
}

/**
 * The ledger client rejects with `LedgerUnavailable` itself; a worker request failure carries it as
 * its cause.
 */
function ledgerUnavailableOf(error: unknown): LedgerUnavailable | undefined {
  if (error instanceof LedgerUnavailable) return error
  if (error instanceof Error && error.cause instanceof LedgerUnavailable) return error.cause
  return undefined
}

export function ledgerUnavailableToolMessage(error: LedgerUnavailable): string {
  return error.state === 'damaged'
    ? `${error.message} Open Watchtower to rebuild it.`
    : `${error.message} Try again once the rebuild in Watchtower finishes.`
}

function toolErrorMessage(error: unknown): string {
  if (error instanceof LedgerToolInputError) return error.message
  const unavailable = ledgerUnavailableOf(error)
  return unavailable ? ledgerUnavailableToolMessage(unavailable) : 'Ledger query failed'
}
