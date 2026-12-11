import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { coachSkillDetectionSlot } from '@/renderer/features/coach-skills/skill-detection-atoms.js'
import { compareSlot } from '@/renderer/features/compare/compare-atoms'
import { modelsSlot } from '@/renderer/features/models/models-atoms'
import { pricingKnownModelsSlot } from '@/renderer/features/models/pricing-atoms'
import { optimizeSlot, yieldSlot } from '@/renderer/features/optimize/optimize-atoms'
import { overviewSlot } from '@/renderer/features/overview/overview-atoms'
import { pullRequestsSlot } from '@/renderer/features/pull-requests/pull-requests-atoms'
import { sessionSlot, sessionRowsSlot } from '@/renderer/features/sessions/sessions-atoms'
import { spendSlot } from '@/renderer/features/spend/spend-atoms'
import { restartRpcQuery } from '@/renderer/platform/atoms/rpc-query.js'
import { searchSlot } from '@/renderer/platform/atoms/search-atoms.js'

/** Called only after a successful clear. Configuration and conversation state survive. */
export function resetLedgerQueries(registry: AtomRegistry.AtomRegistry): void {
  Atom.batch(() => {
    restartRpcQuery(registry, overviewSlot)
    restartRpcQuery(registry, sessionRowsSlot)
    restartRpcQuery(registry, sessionSlot)
    restartRpcQuery(registry, spendSlot)
    restartRpcQuery(registry, modelsSlot)
    restartRpcQuery(registry, pricingKnownModelsSlot)
    restartRpcQuery(registry, pullRequestsSlot)
    restartRpcQuery(registry, compareSlot)
    restartRpcQuery(registry, optimizeSlot)
    restartRpcQuery(registry, yieldSlot)
    restartRpcQuery(registry, coachSkillDetectionSlot)
    restartRpcQuery(registry, searchSlot)
  })
}
