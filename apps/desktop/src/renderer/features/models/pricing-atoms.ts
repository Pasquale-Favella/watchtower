import { configWriteReceiptSchema } from '@watchtower/shared/rpc/config'
import type { ModelAlias, ModelReportRow, PriceOverride } from '@watchtower/shared/schemas/models'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import * as Schema from 'effect/Schema'
import * as Semaphore from 'effect/Semaphore'
import * as Stream from 'effect/Stream'

import { configInvalidationRevisionAtom } from '@/renderer/platform/atoms/config-change-atoms'
import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'
import { isUnpriced } from '@/renderer/platform/lib/models'

type PricingClient = Pick<typeof ApplicationClient, 'runtime' | 'mutation' | 'query'>

export const PRICING_REQUEST = {}
export const KNOWN_MODELS_REQUEST = { period: 'lifetime' as const }

const writeSemaphoreAtom = Atom.keepAlive(Atom.readable(() => Semaphore.makeUnsafe(1)))

interface PricingCommandOptions {
  readonly aliasesSlot: QueryInvalidationTarget
  readonly overridesSlot: QueryInvalidationTarget
  readonly knownModelsSlot: QueryInvalidationTarget
}

interface QueryInvalidationTarget {
  readonly requestAtom: Atom.Atom<unknown>
  readonly resultAtom: Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>
}

type ConfigWriteReceipt = Schema.Schema.Type<typeof configWriteReceiptSchema>

const refreshAfterWrite = Effect.fnUntraced(function* (
  get: Atom.FnContext,
  options: PricingCommandOptions,
  configRevision: number,
) {
  if (get.registry.get(configInvalidationRevisionAtom) < configRevision) {
    yield* Stream.runDrain(
      get.stream(configInvalidationRevisionAtom).pipe(
        Stream.filter(revision => revision >= configRevision),
        Stream.take(1),
      ),
    )
  }

  const registry = get.registry
  const activeQueries = [options.aliasesSlot, options.overridesSlot, options.knownModelsSlot].filter(
    query => registry.get(query.requestAtom) !== null,
  )
  yield* Effect.all(
    activeQueries.map(query => Effect.result(get.result(query.resultAtom, { suspendOnWaiting: true }))),
    { concurrency: 'unbounded' },
  )
})

const createPricingCommandAtoms = (client: PricingClient, options: PricingCommandOptions) => {
  const command = <Input, MutationInput extends { readonly payload: unknown }, MutationError>(
    mutation: Atom.AtomResultFn<MutationInput, ConfigWriteReceipt, MutationError>,
    toMutationInput: (input: Input) => MutationInput,
  ) =>
    client.runtime.fn<Input>()(
      (input, get) =>
        get.registry.get(writeSemaphoreAtom).withPermit(
          Effect.gen(function* () {
            const result = yield* Effect.result(get.setResult(mutation, toMutationInput(input)))
            if (result._tag === 'Failure') {
              const message = result.failure instanceof Error ? result.failure.message : String(result.failure)
              return { ok: false, message } as const
            }

            yield* refreshAfterWrite(get, options, result.success.configRevision)
            return { ok: true } as const
          }),
        ),
      { concurrent: true },
    )

  return {
    addAliasAtom: command(client.mutation('models:addAlias'), (input: ModelAlias) => ({ payload: input })),
    removeAliasAtom: command(client.mutation('models:removeAlias'), (model: string) => ({
      payload: { model },
    })),
    setOverrideAtom: command(client.mutation('models:setPrice'), (input: PriceOverride) => ({
      payload: input,
    })),
    removeOverrideAtom: command(client.mutation('models:removePriceOverride'), (model: string) => ({
      payload: { model },
    })),
  }
}

export function createPricingAtoms(client: PricingClient = ApplicationClient) {
  const aliasesSlot = createRpcQuerySlot({
    key: () => 'aliases',
    query: (_request, selectionId) =>
      client.query('models:getAliases', undefined, { serializationKey: selectionId, reactivityKeys: ['pricing'] }),
  })
  const overridesSlot = createRpcQuerySlot({
    key: () => 'overrides',
    query: (_request, selectionId) =>
      client.query('models:getPriceOverrides', undefined, {
        serializationKey: selectionId,
        reactivityKeys: ['pricing'],
      }),
  })
  const knownModelsSlot = createRpcQuerySlot({
    key: () => 'known-models',
    query: (_request, selectionId) =>
      client.query(
        'models:view',
        { scope: KNOWN_MODELS_REQUEST },
        {
          serializationKey: selectionId,
          reactivityKeys: ['ledger', 'pricing'],
        },
      ),
  })
  const commandAtoms = createPricingCommandAtoms(client, { aliasesSlot, overridesSlot, knownModelsSlot })

  const { addAliasAtom, removeAliasAtom, setOverrideAtom, removeOverrideAtom } = commandAtoms
  const knownModelsAtom = Atom.readable<ModelReportRow[] | null>(get => {
    const payload = AsyncResult.value(get(knownModelsSlot.resultAtom))
    return Option.isSome(payload) ? (payload.value?.byModel ?? []) : null
  })
  const unpricedModelsAtom = Atom.readable(get => (get(knownModelsAtom) ?? []).filter(isUnpriced))
  const pricedModelsAtom = Atom.readable(get => (get(knownModelsAtom) ?? []).filter(model => model.costUSD > 0))

  return {
    aliasesSlot,
    overridesSlot,
    knownModelsSlot,
    addAliasAtom,
    removeAliasAtom,
    setOverrideAtom,
    removeOverrideAtom,
    knownModelsAtom,
    unpricedModelsAtom,
    pricedModelsAtom,
  }
}

const defaultPricingAtoms = createPricingAtoms()

/** Each form uses the shared native mutation atoms and a distinct command result atom. */
export function createPricingCommandFamily(
  client: PricingClient = ApplicationClient,
  options: PricingCommandOptions = {
    aliasesSlot: defaultPricingAtoms.aliasesSlot,
    overridesSlot: defaultPricingAtoms.overridesSlot,
    knownModelsSlot: defaultPricingAtoms.knownModelsSlot,
  },
) {
  return createPricingCommandAtoms(client, options)
}

export const aliasesPricingCommands = createPricingCommandFamily()
export const pricingPaneCommands = createPricingCommandFamily()
export const quickAddPricingCommands = createPricingCommandFamily()

export const {
  aliasesSlot: pricingAliasesSlot,
  overridesSlot: pricingOverridesSlot,
  knownModelsSlot: pricingKnownModelsSlot,
  addAliasAtom,
  removeAliasAtom,
  setOverrideAtom,
  removeOverrideAtom,
  knownModelsAtom,
  unpricedModelsAtom,
  pricedModelsAtom,
} = defaultPricingAtoms
