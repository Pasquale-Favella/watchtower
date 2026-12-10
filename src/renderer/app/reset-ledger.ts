import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { coachSkillDetection } from '@/renderer/features/coach-skills/skill-detection-atoms.js'
import { compareQuery } from '@/renderer/features/compare/compare-atoms'
import { modelsQuery } from '@/renderer/features/models/models-atoms'
import { pricingKnownModelsQuery } from '@/renderer/features/models/pricing-atoms'
import { optimizeQuery, yieldQuery } from '@/renderer/features/optimize/optimize-atoms'
import { overviewQuery } from '@/renderer/features/overview/overview-atoms'
import { pullRequestsQuery } from '@/renderer/features/pull-requests/pull-requests-atoms'
import { sessionQuery, sessionRowsQuery } from '@/renderer/features/sessions/sessions-atoms'
import { spendQuery } from '@/renderer/features/spend/spend-atoms'
import { restartRpcQuery } from '@/renderer/platform/atoms/rpc-query.js'
import { searchSlot } from '@/renderer/platform/atoms/search-atoms.js'

/** Called only after a successful clear. Configuration and conversation state survive. */
export function resetLedgerQueries(registry: AtomRegistry.AtomRegistry): void {
  Atom.batch(() => {
    restartRpcQuery(registry, overviewQuery)
    restartRpcQuery(registry, sessionRowsQuery)
    restartRpcQuery(registry, sessionQuery)
    restartRpcQuery(registry, spendQuery)
    restartRpcQuery(registry, modelsQuery)
    restartRpcQuery(registry, pricingKnownModelsQuery)
    restartRpcQuery(registry, pullRequestsQuery)
    restartRpcQuery(registry, compareQuery)
    restartRpcQuery(registry, optimizeQuery)
    restartRpcQuery(registry, yieldQuery)
    restartRpcQuery(registry, coachSkillDetection)
    restartRpcQuery(registry, searchSlot)
  })
}
