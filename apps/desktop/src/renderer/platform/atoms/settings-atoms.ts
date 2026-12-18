import type { ActiveCurrency, CurrencyOption } from '@watchtower/shared/schemas/fx'
import * as Effect from 'effect/Effect'
import * as Atom from 'effect/reactivity/Atom'
import * as Semaphore from 'effect/Semaphore'

import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'

const CADENCE_REQUEST = {}
const CURRENCY_REQUEST = {}
const CURRENCY_OPTIONS_REQUEST = {}

const cadenceWriteSemaphoreAtom = Atom.keepAlive(Atom.readable(() => Semaphore.makeUnsafe(1)))
const currencyWriteSemaphoreAtom = Atom.keepAlive(Atom.readable(() => Semaphore.makeUnsafe(1)))

export const createSettingsAtoms = (client: typeof ApplicationClient = ApplicationClient) => {
  const cadenceAtom = Atom.keepAlive(Atom.make('1m'))
  const cadenceRevisionAtom = Atom.keepAlive(Atom.make(0))
  const activeCurrencyAtom = Atom.keepAlive(Atom.make<ActiveCurrency>({ code: 'USD', symbol: '$', rate: 1 }))
  const currencyRevisionAtom = Atom.keepAlive(Atom.make(0))
  const currencyOptionsAtom = Atom.keepAlive(Atom.make<CurrencyOption[]>([]))

  const cadenceSlot = createRpcQuerySlot({
    key: () => 'cadence',
    query: (_request, selectionId) => client.query('cadence:get', undefined, { serializationKey: selectionId }),
  })
  const currencySlot = createRpcQuerySlot({
    key: () => 'currency',
    query: (_request, selectionId) => client.query('currency:get', undefined, { serializationKey: selectionId }),
  })
  const currencyOptionsSlot = createRpcQuerySlot({
    key: () => 'currency-options',
    query: (_request, selectionId) => client.query('currency:list', undefined, { serializationKey: selectionId }),
  })

  const loadCadenceAtom = client.runtime.fn<undefined>()(
    (_, get) =>
      Effect.gen(function* () {
        const revision = get(cadenceRevisionAtom)
        if (get.registry.get(cadenceSlot.requestAtom) === null)
          get.registry.set(cadenceSlot.requestAtom, CADENCE_REQUEST)
        else get.registry.set(cadenceSlot.refreshAtom, undefined)
        const cadence = yield* get.result(cadenceSlot.resultAtom, { suspendOnWaiting: true })
        if (get(cadenceRevisionAtom) === revision) get.set(cadenceAtom, cadence)
        return cadence
      }),
    { concurrent: true },
  )

  const loadCurrencyAtom = client.runtime.fn<undefined>()(
    (_, get) =>
      Effect.gen(function* () {
        const revision = get(currencyRevisionAtom)
        if (get.registry.get(currencySlot.requestAtom) === null)
          get.registry.set(currencySlot.requestAtom, CURRENCY_REQUEST)
        else get.registry.set(currencySlot.refreshAtom, undefined)
        const currency = yield* get.result(currencySlot.resultAtom, { suspendOnWaiting: true })
        if (get(currencyRevisionAtom) === revision) get.set(activeCurrencyAtom, currency)
        return currency
      }),
    { concurrent: true },
  )

  const loadCurrencyOptionsAtom = client.runtime.fn<undefined>()(
    (_, get) =>
      Effect.gen(function* () {
        if (get.registry.get(currencyOptionsSlot.requestAtom) === null)
          get.registry.set(currencyOptionsSlot.requestAtom, CURRENCY_OPTIONS_REQUEST)
        else get.registry.set(currencyOptionsSlot.refreshAtom, undefined)
        const options = yield* get.result(currencyOptionsSlot.resultAtom, { suspendOnWaiting: true })
        get.set(currencyOptionsAtom, options)
        return options
      }),
    { concurrent: true },
  )

  const cadenceMutation = client.mutation('cadence:set')
  const setCadenceAtom = client.runtime.fn<string>()(
    (value, get) =>
      Effect.gen(function* () {
        get.set(cadenceRevisionAtom, get(cadenceRevisionAtom) + 1)
        return yield* get.registry.get(cadenceWriteSemaphoreAtom).withPermit(
          Effect.gen(function* () {
            const result = yield* Effect.result(get.setResult(cadenceMutation, { payload: { value } }))
            get.set(cadenceRevisionAtom, get(cadenceRevisionAtom) + 1)
            if (result._tag === 'Failure') return yield* Effect.fail(result.failure)
            get.set(cadenceAtom, result.success)
            return result.success
          }),
        )
      }),
    { concurrent: true },
  )

  const currencyMutation = client.mutation('currency:set')
  const setCurrencyAtom = client.runtime.fn<string>()(
    (code, get) =>
      Effect.gen(function* () {
        get.set(currencyRevisionAtom, get(currencyRevisionAtom) + 1)
        return yield* get.registry.get(currencyWriteSemaphoreAtom).withPermit(
          Effect.gen(function* () {
            const revision = get(currencyRevisionAtom)
            const result = yield* Effect.result(get.setResult(currencyMutation, { payload: { code } }))
            const unchanged = get(currencyRevisionAtom) === revision
            get.set(currencyRevisionAtom, get(currencyRevisionAtom) + 1)
            if (result._tag === 'Failure') return yield* Effect.fail(result.failure)
            if (unchanged) get.set(activeCurrencyAtom, result.success)
            return result.success
          }),
        )
      }),
    { concurrent: true },
  )

  const currencyChangedAtom = Atom.writable(
    get => get(activeCurrencyAtom),
    (context, currency: ActiveCurrency) => {
      context.set(currencyRevisionAtom, context.get(currencyRevisionAtom) + 1)
      context.set(activeCurrencyAtom, currency)
    },
  )

  return {
    cadenceAtom,
    activeCurrencyAtom,
    currencyOptionsAtom,
    cadenceSlot,
    currencySlot,
    currencyOptionsSlot,
    loadCadenceAtom,
    loadCurrencyAtom,
    loadCurrencyOptionsAtom,
    setCadenceAtom,
    setCurrencyAtom,
    currencyChangedAtom,
  }
}

export type SettingsAtoms = ReturnType<typeof createSettingsAtoms>

const defaultSettingsAtoms = createSettingsAtoms()

export const {
  cadenceAtom,
  activeCurrencyAtom,
  currencyOptionsAtom,
  loadCadenceAtom,
  loadCurrencyAtom,
  loadCurrencyOptionsAtom,
  setCadenceAtom,
  setCurrencyAtom,
  currencyChangedAtom,
} = defaultSettingsAtoms
