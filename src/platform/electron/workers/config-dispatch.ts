import * as Effect from 'effect/Effect'
import type { SchemaError } from 'effect/Schema'
import type { SqlError } from 'effect/sql/SqlError'

import {
  addModelAlias,
  dismissSkill,
  type LedgerConfigValidationError,
  removeModelAlias,
  removeModelPrice,
  setLedgerMcpStartupMode,
  setModelPrice,
} from '@/core/application/commands/ledger-config-commands.js'
import { LedgerConfig } from '@/core/ports/repository.js'
import type { DbWorkerCall, DbWorkerTag } from '@/platform/electron/workers/rpc-operations.js'

type ConfigRequest = Effect.Effect<unknown, SqlError | SchemaError | LedgerConfigValidationError, LedgerConfig>

function acknowledgeChange(
  command: Effect.Effect<void, SqlError | LedgerConfigValidationError, LedgerConfig>,
  changed: Effect.Effect<void>,
): ConfigRequest {
  return command.pipe(Effect.andThen(changed), Effect.as({ ok: true }))
}

/** The worker operations answered by a ledger configuration command or read. */
export type LedgerConfigTag =
  | 'skills:dismiss'
  | 'models:addAlias'
  | 'models:getAliases'
  | 'models:removeAlias'
  | 'models:getPriceOverrides'
  | 'models:removePriceOverride'
  | 'models:setPrice'
  | 'ledger-mcp:startup:get'
  | 'ledger-mcp:startup:set'

const LEDGER_CONFIG_TAGS: ReadonlySet<DbWorkerTag> = new Set<LedgerConfigTag>([
  'skills:dismiss',
  'models:addAlias',
  'models:getAliases',
  'models:removeAlias',
  'models:getPriceOverrides',
  'models:removePriceOverride',
  'models:setPrice',
  'ledger-mcp:startup:get',
  'ledger-mcp:startup:set',
])

export function isLedgerConfigCall(call: DbWorkerCall): call is DbWorkerCall<LedgerConfigTag> {
  return LEDGER_CONFIG_TAGS.has(call.tag)
}

/** Select an application command for the worker's existing runtime. */
export function ledgerConfigRequest(call: DbWorkerCall<LedgerConfigTag>, changed: Effect.Effect<void>): ConfigRequest {
  switch (call.tag) {
    case 'skills:dismiss':
      return dismissSkill(call.payload).pipe(Effect.as({ ok: true }))
    case 'models:addAlias':
      return acknowledgeChange(addModelAlias(call.payload.model, call.payload.aliasOf), changed)
    case 'models:getAliases':
      return Effect.flatMap(LedgerConfig, config => config.getModelAliases())
    case 'models:removeAlias':
      return acknowledgeChange(removeModelAlias(call.payload.model), changed)
    case 'models:getPriceOverrides':
      return Effect.flatMap(LedgerConfig, config => config.getPriceOverrides())
    case 'models:removePriceOverride':
      return acknowledgeChange(removeModelPrice(call.payload.model), changed)
    case 'models:setPrice':
      return acknowledgeChange(
        setModelPrice(call.payload.model, call.payload.inputPricePerMillion, call.payload.outputPricePerMillion),
        changed,
      )
    case 'ledger-mcp:startup:get':
      return Effect.flatMap(LedgerConfig, config => config.getLedgerMcpStartupMode())
    case 'ledger-mcp:startup:set':
      return setLedgerMcpStartupMode(call.payload.mode)
  }
}
