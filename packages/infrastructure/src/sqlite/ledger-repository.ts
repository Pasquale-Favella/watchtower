import { LedgerExportReads } from '@watchtower/core/ports/ledger-export-reads'
import { LedgerSessionReads } from '@watchtower/core/ports/ledger-session-reads'
import { LedgerViewReads } from '@watchtower/core/ports/ledger-view-reads'
import { LedgerConfig, LedgerIngest, LedgerQueries } from '@watchtower/core/ports/repository'
import * as Layer from 'effect/Layer'
import * as SqlClient from 'effect/sql/SqlClient'

import { LedgerConfigLive } from './ledger-config-live.js'
import { LedgerExportReadsLive } from './ledger-export-reads-live.js'
import { LedgerIngestLive } from './ledger-ingest-live.js'
import { LedgerQueriesLive } from './ledger-queries-live.js'
import { LedgerSessionReadsLive } from './ledger-session-reads-live.js'
import { LedgerViewReadsLive } from './ledger-view-reads-live.js'

export { LedgerExportReads, type LedgerExportReadsPort } from '@watchtower/core/ports/ledger-export-reads'
export { LedgerSessionReads, type LedgerSessionReadsPort } from '@watchtower/core/ports/ledger-session-reads'
export { LedgerViewReads, type LedgerViewReadsPort } from '@watchtower/core/ports/ledger-view-reads'
export {
  LedgerConfig,
  type LedgerConfigPort,
  LedgerIngest,
  type LedgerIngestPort,
  LedgerQueries,
  type LedgerQueriesPort,
  type LedgerRequestSnapshotData,
} from '@watchtower/core/ports/repository'

/** All ledger capabilities over the caller-owned SqlClient; no connection is created here. */
export const LedgerPortsLayer: Layer.Layer<
  LedgerIngest | LedgerQueries | LedgerConfig | LedgerSessionReads | LedgerViewReads | LedgerExportReads,
  never,
  SqlClient.SqlClient
> = Layer.mergeAll(
  LedgerIngestLive,
  LedgerQueriesLive,
  LedgerConfigLive,
  LedgerSessionReadsLive,
  LedgerViewReadsLive,
  LedgerExportReadsLive,
)
