import type { IncomingMessage, ServerResponse } from 'node:http'

import { handleMcpHttpRequest } from '@watchtower/infrastructure/mcp/http-server'
import type * as Effect from 'effect/Effect'

import type { LedgerMcpQueries } from './query-api.js'
import { createLedgerMcpServer } from './server.js'

/** Ledger request workflow over the shared loopback transport. */
export function handleLedgerMcpHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  queries: LedgerMcpQueries,
  token: string,
): Effect.Effect<void> {
  return handleMcpHttpRequest(req, res, token, () => createLedgerMcpServer(queries))
}
