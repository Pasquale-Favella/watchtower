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
} from '@watchtower/core/application/commands/ledger-config-commands'
import { LedgerConfig } from '@watchtower/core/ports/repository'
import type { DbWorkerCall, OperationHandlers } from '@/platform/electron/workers/rpc-operations.js'
import type { WorkerConfigRpcs } from '@watchtower/shared/rpc/worker'

type ConfigRequest = Effect.Effect<unknown, SqlError | SchemaError | LedgerConfigValidationError, LedgerConfig>

function acknowledgeChange(
  command: Effect.Effect<void, SqlError | LedgerConfigValidationError, LedgerConfig>,
  changed: Effect.Effect<void>,
): ConfigRequest {
  return command.pipe(Effect.andThen(changed), Effect.as({ ok: true }))
}

/** The refresh cadence also reschedules the background scan, so the worker context answers it. */
type ConfigHandlers = Omit<
  OperationHandlers<typeof WorkerConfigRpcs, SqlError | SchemaError | LedgerConfigValidationError, LedgerConfig>,
  'cadence:get' | 'cadence:set'
>

/** The worker operations answered by a ledger configuration command or read. */
export type LedgerConfigTag = keyof ConfigHandlers

/** One application command or read per operation; `changed` follows each acknowledged write. */
function configHandlers(changed: Effect.Effect<void>): ConfigHandlers {
  return {
    'skills:dismiss': payload => dismissSkill(payload).pipe(Effect.as({ ok: true })),
    'models:addAlias': ({ model, aliasOf }) => acknowledgeChange(addModelAlias(model, aliasOf), changed),
    'models:getAliases': () => Effect.flatMap(LedgerConfig, config => config.getModelAliases()),
    'models:removeAlias': ({ model }) => acknowledgeChange(removeModelAlias(model), changed),
    'models:getPriceOverrides': () => Effect.flatMap(LedgerConfig, config => config.getPriceOverrides()),
    'models:removePriceOverride': ({ model }) => acknowledgeChange(removeModelPrice(model), changed),
    'models:setPrice': ({ model, inputPricePerMillion, outputPricePerMillion }) =>
      acknowledgeChange(setModelPrice(model, inputPricePerMillion, outputPricePerMillion), changed),
    'ledger-mcp:startup:get': () => Effect.flatMap(LedgerConfig, config => config.getLedgerMcpStartupMode()),
    'ledger-mcp:startup:set': ({ mode }) => setLedgerMcpStartupMode(mode),
  }
}

const LEDGER_CONFIG_TAGS: ReadonlySet<string> = new Set(Object.keys(configHandlers(Effect.void)))

export function isLedgerConfigCall(call: DbWorkerCall): call is DbWorkerCall<LedgerConfigTag> {
  return LEDGER_CONFIG_TAGS.has(call.tag)
}

/** Select an application command for the worker's existing runtime. */
export function ledgerConfigRequest(call: DbWorkerCall<LedgerConfigTag>, changed: Effect.Effect<void>): ConfigRequest {
  // The tag selects both the handler and its payload type; TypeScript cannot
  // correlate the two members of the closed call union.
  const handler = configHandlers(changed)[call.tag] as (payload: unknown) => ConfigRequest
  return handler(call.payload)
}
