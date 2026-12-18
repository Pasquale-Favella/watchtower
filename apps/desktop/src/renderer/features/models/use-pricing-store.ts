import { RegistryContext, useAtomSet, useAtomValue } from '@effect/atom-react'
import { useContext, useEffect } from 'react'

import {
  aliasesPricingCommands,
  KNOWN_MODELS_REQUEST,
  pricedModelsAtom,
  PRICING_REQUEST,
  pricingAliasesSlot,
  pricingCommandErrorsAtom,
  pricingKnownModelsSlot,
  pricingOverridesSlot,
  pricingPaneCommands,
  quickAddPricingCommands,
  unpricedModelsAtom,
} from '@/renderer/features/models/pricing-atoms'
import { pinWindowAtom, useRemote } from '@/renderer/platform/hooks/use-remote-query'

/** Pricing state and commands consumed by the aliases settings pane. */
export function useAliasPricingStore() {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, aliasesPricingCommands.addAliasAtom)
    pinWindowAtom(registry, aliasesPricingCommands.removeAliasAtom)
  }, [registry])

  return {
    aliases: useRemote(pricingAliasesSlot, PRICING_REQUEST, undefined, () => 'aliases'),
    overrides: useRemote(pricingOverridesSlot, PRICING_REQUEST, undefined, () => 'overrides'),
    knownModels: useRemote(pricingKnownModelsSlot, KNOWN_MODELS_REQUEST, undefined, () => 'known-models'),
    addAlias: useAtomSet(aliasesPricingCommands.addAliasAtom, { mode: 'promise' }),
    removeAlias: useAtomSet(aliasesPricingCommands.removeAliasAtom, { mode: 'promise' }),
    commandErrors: useAtomValue(pricingCommandErrorsAtom),
    unpriced: useAtomValue(unpricedModelsAtom),
    priced: useAtomValue(pricedModelsAtom),
  }
}

/** Pricing state and commands consumed by the manual override pane. */
export function useOverridePricingStore() {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, pricingPaneCommands.setOverrideAtom)
    pinWindowAtom(registry, pricingPaneCommands.removeOverrideAtom)
  }, [registry])

  return {
    overrides: useRemote(pricingOverridesSlot, PRICING_REQUEST, undefined, () => 'overrides'),
    aliases: useRemote(pricingAliasesSlot, PRICING_REQUEST, undefined, () => 'aliases'),
    knownModels: useRemote(pricingKnownModelsSlot, KNOWN_MODELS_REQUEST, undefined, () => 'known-models'),
    setOverride: useAtomSet(pricingPaneCommands.setOverrideAtom, { mode: 'promise' }),
    removeOverride: useAtomSet(pricingPaneCommands.removeOverrideAtom, { mode: 'promise' }),
    commandErrors: useAtomValue(pricingCommandErrorsAtom),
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
