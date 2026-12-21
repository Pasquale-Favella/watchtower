import { RegistryContext, useAtomSet, useAtomValue } from '@effect/atom-react'
import { useCallback, useContext, useEffect } from 'react'

import {
  aliasesPricingCommands,
  KNOWN_MODELS_REQUEST,
  pricedModelsAtom,
  PRICING_REQUEST,
  pricingAliasesSlot,
  pricingKnownModelsSlot,
  pricingOverridesSlot,
  pricingPaneCommands,
  quickAddPricingCommands,
  unpricedModelsAtom,
} from '@/renderer/features/models/pricing-atoms'
import { pinWindowAtom, useRemote } from '@/renderer/platform/hooks/use-remote-query'
import { reportCommand } from '@/renderer/platform/lib/error-toast'

/**
 * Pricing state and commands consumed by the aliases settings pane. Each command reports its own result where it
 * finishes (ADR 0059): a failure is an error toast, and the returned flag tells the pane whether to reset its form.
 */
export function useAliasPricingStore() {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, aliasesPricingCommands.addAliasAtom)
    pinWindowAtom(registry, aliasesPricingCommands.removeAliasAtom)
  }, [registry])
  const runAdd = useAtomSet(aliasesPricingCommands.addAliasAtom, { mode: 'promise' })
  const runRemove = useAtomSet(aliasesPricingCommands.removeAliasAtom, { mode: 'promise' })
  const addAlias = useCallback(
    (alias: { readonly model: string; readonly aliasOf: string }) =>
      reportCommand('settings:aliases:add', "Couldn't add the alias", runAdd(alias)),
    [runAdd],
  )
  const removeAlias = useCallback(
    (model: string) => reportCommand(`settings:aliases:remove:${model}`, "Couldn't remove the alias", runRemove(model)),
    [runRemove],
  )

  return {
    aliases: useRemote(pricingAliasesSlot, PRICING_REQUEST, undefined, () => 'aliases'),
    overrides: useRemote(pricingOverridesSlot, PRICING_REQUEST, undefined, () => 'overrides'),
    knownModels: useRemote(pricingKnownModelsSlot, KNOWN_MODELS_REQUEST, undefined, () => 'known-models'),
    addAlias,
    removeAlias,
    adding: useAtomValue(aliasesPricingCommands.addAliasAtom).waiting,
    unpriced: useAtomValue(unpricedModelsAtom),
    priced: useAtomValue(pricedModelsAtom),
  }
}

/** Pricing state and commands consumed by the manual override pane; commands report like the aliases pane's. */
export function useOverridePricingStore() {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, pricingPaneCommands.setOverrideAtom)
    pinWindowAtom(registry, pricingPaneCommands.removeOverrideAtom)
  }, [registry])
  const runSet = useAtomSet(pricingPaneCommands.setOverrideAtom, { mode: 'promise' })
  const runRemove = useAtomSet(pricingPaneCommands.removeOverrideAtom, { mode: 'promise' })
  const setOverride = useCallback(
    (override: Parameters<typeof runSet>[0]) =>
      reportCommand('settings:pricing:set', "Couldn't save the price override", runSet(override)),
    [runSet],
  )
  const removeOverride = useCallback(
    (model: string) =>
      reportCommand(`settings:pricing:remove:${model}`, "Couldn't remove the price override", runRemove(model)),
    [runRemove],
  )

  return {
    overrides: useRemote(pricingOverridesSlot, PRICING_REQUEST, undefined, () => 'overrides'),
    aliases: useRemote(pricingAliasesSlot, PRICING_REQUEST, undefined, () => 'aliases'),
    knownModels: useRemote(pricingKnownModelsSlot, KNOWN_MODELS_REQUEST, undefined, () => 'known-models'),
    setOverride,
    removeOverride,
    saving: useAtomValue(pricingPaneCommands.setOverrideAtom).waiting,
    unpriced: useAtomValue(unpricedModelsAtom),
  }
}

/** Pricing state and commands consumed by the model quick-add dialog. */
export function useQuickAddPricingStore() {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, quickAddPricingCommands.addAliasAtom)
    pinWindowAtom(registry, quickAddPricingCommands.setOverrideAtom)
  }, [registry])

  return {
    aliases: useRemote(pricingAliasesSlot, PRICING_REQUEST),
    overrides: useRemote(pricingOverridesSlot, PRICING_REQUEST),
    addAlias: useAtomSet(quickAddPricingCommands.addAliasAtom, { mode: 'promise' }),
    setOverride: useAtomSet(quickAddPricingCommands.setOverrideAtom, { mode: 'promise' }),
  }
}
