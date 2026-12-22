import * as Schema from 'effect/Schema'

const writable = Schema.mutableKey

/** The server always starts on demand; `at-launch` only makes the first start earlier. */
export const ledgerMcpStartupModeSchema = Schema.Literals(['on-demand', 'at-launch'])
export type LedgerMcpStartupMode = Schema.Schema.Type<typeof ledgerMcpStartupModeSchema>

/** The bearer token is excluded on purpose: only the explicit copy-config action returns it. */
export const ledgerMcpStatusSchema = Schema.Struct({
  startupMode: writable(ledgerMcpStartupModeSchema),
  running: writable(Schema.Boolean),
  url: writable(Schema.NullOr(Schema.String)),
})
export type LedgerMcpStatus = Schema.Schema.Type<typeof ledgerMcpStatusSchema>

/** JSON config to paste into the `mcpServers` of any MCP client. */
export const ledgerMcpConnectionSchema = Schema.Struct({
  url: writable(Schema.String),
  config: writable(Schema.String),
})
export type LedgerMcpConnection = Schema.Schema.Type<typeof ledgerMcpConnectionSchema>
