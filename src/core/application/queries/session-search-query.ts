import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import type { SqlError } from 'effect/sql/SqlError'

import { type SearchHit, searchHitSchema } from '@/shared/schemas/views.js'
import type { PricingCatalogue } from '@/core/domain/pricing/pricing-calculation.js'
import { searchSessionsFromData } from '@/core/analytics/projections/session-search-calculation.js'
import { LedgerSessionReads } from '@/core/ports/ledger-session-reads.js'

const decodeUnknownEffectMutableArraySearchHit = Schema.decodeUnknownEffect(
  Schema.mutable(Schema.Array(searchHitSchema)),
)

export const querySessionSearch = Effect.fn('querySessionSearch')(function* (input: {
  readonly catalogue: PricingCatalogue
  readonly query: string
}): Effect.fn.Return<SearchHit[], SqlError | Schema.SchemaError, LedgerSessionReads> {
  const term = input.query.trim()
  if (!term) return []
  const reads = yield* LedgerSessionReads
  const data = yield* reads.getSessionSearchData()
  return yield* decodeUnknownEffectMutableArraySearchHit(searchSessionsFromData(data, term, input.catalogue))
})
