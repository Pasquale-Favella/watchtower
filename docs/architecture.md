# Watchtower architecture

The Watchtower server process (`apps/server`) owns the application control
plane; the Electron main process is a shell that starts it, owns windows, the
tray, previews and updates, and serves the native capabilities the server asks
for ([ADR 0060](./adr/0060-standalone-server-process.md)). The db-worker owns the
data pipeline: it discovers and parses tool session files, maintains the
session cache, and writes per-file changes to the local SQLite ledger. Views
derive their results from that ledger at query time.

At launch the shell opens the application window, then starts the server. The
window's connection is held until the server is attached. The agent processes
the server starts on its own (connection inspections, harness probes) wait 5
more seconds; anything the user asks for starts at once.

## Engine and interface boundaries

Watchtower uses the source structure defined in
[ADR 0038](./adr/0038-engine-core-and-desktop-adapters.md). Desktop and MCP
already consume the same application queries. The separation makes that reuse
explicit and prevents the core from depending on either interface.

```text
src/
  core/
    domain/
      observations/
      sessions/
      providers/
      pricing/
      evidence/
    ingestion/
      discovery/
      parsers/
      normalization/
      reconciliation/
    analytics/
      metrics/
      detectors/
      attribution/
      projections/
    application/
      queries/
      commands/
    ports/
      repository.ts
      filesystem.ts
      clock.ts
      process.ts
  infrastructure/
    sqlite/
    provider-adapters/
    agent-harnesses/
    ingestion/
    pricing/
    runtime/
  platform/
    electron/
      main/
      preload/
      workers/
    mcp/
  renderer/
    components/
    features/
    stores/
  shared/
```

The tree lists the main ownership boundaries. Core queries and commands depend
on capability contracts in `core/ports/`. Infrastructure implements those
contracts. The Node engine composition in
[`infrastructure/runtime/engine-runtime.ts`](../src/infrastructure/runtime/engine-runtime.ts)
selects the SQLite connection, provider IO and live services. Worker supervision
and transport remain in `platform/electron/workers/`. The main-process ledger
MCP endpoint forwards read-only queries through `DbWorkerClient`. `ScanSources`
keeps provider/cache IO outside the core scan command, and the process port keeps Harness detection and ACP
dependencies out of ingestion. The filesystem and clock ports use the existing
Effect services.

The renderer consumes shared contracts through the preload bridge. ESLint
rejects renderer/preload imports of engine implementations and rejects core
imports of infrastructure, platform, Electron or React, including types.
The build emits worker entries and a ledger MCP stdio proxy under `out/main/`.

This separation does not establish a new distributable product. A future CLI
can compose the engine in plain Node, as the ingestion/query smoke test does,
but must choose its own database/cache paths and disposal policy. The desktop
ledger still has one writer. Provider path and pricing snapshots remain local
to their isolate. Replacing SQLite, Effect or the desktop stack would address
different problems; this extraction provides no evidence for doing so.

### Source imports and component generation

`@/` resolves to `src/` in every process and test environment. TypeScript
projects inherit this mapping from the root `tsconfig.json`; Electron Vite
applies it to main, preload and renderer builds. Use paths such as
`@/core/ports/repository.js` and `@/renderer/components/ui/button`.
ESLint checks resolved dependencies, so aliases preserve the same architectural
restrictions as relative imports.

`components.json` directs shadcn to `@/renderer/components`, with UI components
under `components/ui`, utilities under `@/renderer/shared/lib`, and hooks under
`@/renderer/shared/hooks`. The Tailwind stylesheet remains
`apps/desktop/src/renderer/assets/main.css`.

## App map

Each backend isolate owns its Effect runtime and resources. Each renderer
window owns an Atom registry and a shared Atom runtime factory. Solid arrows show
calls, data, and events. Dashed arrows show lifecycle ownership. The db-worker
runs the application queries and owns the ledger SQLite connection.

```mermaid
flowchart TB
    subgraph renderer["Sandboxed renderer"]
        ui["React views and feature store hooks"]
        workflows["Window-owned query and workflow atoms"]
        decoder["Synchronous Effect Schema decoder"]
        ui --> workflows
        workflows ~~~ decoder
    end

    preload["Preload contextBridge<br/>Versioned RPC port and immutable metadata"]

    subgraph main["Watchtower server process · MainRuntime"]
        ipc["RPC/IPC handlers and worker client"]
        shell["BackgroundShell<br/>Tray, orb, windows, subscriptions"]
        coach["Workspace execution<br/>Coach chat Runs"]
        sdk["Loopback ledger MCP endpoint<br/>Tools, resources, prompts"]
    end

    subgraph worker["db-worker thread · EngineRuntime"]
        supervisor["Scan supervisor<br/>Cadence, coalescing, cancellation"]
        scan["scanLedger and provider pipeline<br/>Discovery, extraction, cache, deltas"]
        queries["Application queries and commands<br/>Schema-validated query results"]
        calculations["Pure calculations<br/>Scope, pricing, aggregation"]
        repository["Repository capabilities<br/>Ingest, focused reads, live settings"]
        sql["One Effect SQL client<br/>Synchronous transactions, single writer"]
    end

    harness["Coding-agent CLI<br/>Harness Connection"]
    proxy["Ledger MCP stdio proxy"]
    sources[("Tool session stores<br/>SQLite, JSONL, JSON")]
    cache[("Session cache<br/>Per-file fingerprints")]
    ledger[("ledger.db<br/>Transcript facts and persisted settings")]

    workflows -->|"AtomRpc queries and Effect workflows"| preload
    preload -->|"Effect RPC over loopback WebSocket"| ipc
    ipc -->|"Results and events"| preload
    preload -->|"Incoming payloads"| decoder
    decoder -->|"Validated data or visible error state"| ui

    ipc -->|"Worker messages: queries and commands"| queries
    queries -->|"Read facts or change settings"| repository
    queries -->|"Decoded facts and pricing inputs"| calculations
    calculations -->|"Calculated values"| queries
    queries -->|"Serialized results"| ipc
    ipc -->|"Manual refresh or abort"| supervisor
    supervisor -->|"Owned scan fiber"| scan
    scan -->|"Read source files"| sources
    scan -->|"Reconcile fingerprints and cached calls"| cache
    scan -->|"Per-file deltas"| repository
    repository --> sql
    sql -->|"Read and write"| ledger
    scan -->|"Progress and scan outcome"| supervisor
    supervisor -->|"Progress and store:changed"| ipc

    ipc -->|"Workspace RPCs"| coach
    coach <-->|"Agent driver requests and events"| harness
    coach -->|"Acquire MCP attachment"| sdk
    harness <-->|"Bearer-authenticated loopback HTTP"| sdk
    harness <-->|"MCP over stdio"| proxy
    proxy <-->|"Bearer-authenticated loopback HTTP"| sdk
    sdk -->|"Read-only queries through DbWorkerClient"| ipc
```

The diagram shows the core scan, query, and Coach paths. HTTP pricing/FX
clients, Config, Clock, and the Operational log support the owning runtime
as described [below](#the-effect-first-backend). `BackgroundShell` owns native
UI resources in the Electron shell, which serves windows over a MessagePort and
reaches the server as its host client.
For each request arrow, the response returns to its caller; selected result
and event paths are drawn explicitly.

### Following a request through the app

1. A manual refresh enters through the preload API and main's worker client.
   The worker supervisor coalesces it with any active scan and owns the scan
   fiber. `scanLedger` composes provider discovery, parser streams, cache IO,
   and per-file ingest. Provider records pass extraction Schema validation;
   malformed declared fields increment the provider's `unparsed` count.
   The first scan covers lifetime history. Later scans reuse fingerprints
   and cached calls, while each changed file commits atomically to the ledger.
2. The worker sends progress and completion events to main for relay.
   `store:changed` invalidates active queries in each window's Reactivity
   service. All analytical Sections use native AtomRpc queries over the versioned
   Electron MessagePort. Main forwards each application query to the
   worker. That query obtains decoded facts and live settings through
   a focused repository capability, runs pure calculations, and validates
   the outgoing payload with Effect Schema. Main forwards the result and the
   renderer decodes it again before publishing the Atom's `AsyncResult`.
   The app window keeps one scoped RPC client across port generations. Disconnects
   fail admitted calls; reconnection reads an authoritative snapshot and invalidates
   queries without replaying commands. App, panel and beacon own role-specific
   lifecycle streams. App snapshots carry versions immediately; metadata hydration
   runs separately. Ledger generations fence cleared or replaced worker state.
   Each RPC connection admits at most 64 active requests. The worker client also
   admits at most 128 distinct ordinary operations across connections, including
   recovery waits. RPC cancellation does not release an unfinished worker operation.
   Shared reads reuse admission; scan abort and shutdown retain control access.
3. An Alias or Price override edit follows a worker command route into
   `LedgerConfig`. Subsequent queries use the updated setting to reprice the
   existing facts. The edit requires no transcript rescan. Each repository
   operation completes its SQLite transaction without Promise yields.
   RPC pricing writes return a confirmed config revision. The renderer waits
   for its authoritative event revision and the active query refresh, so a
   different window's earlier event cannot confirm the wrong write.
   Clear commands return a ledger generation; the renderer waits until its reset
   has been applied before rescanning, with one authoritative invalidation owner.
4. Coach starts runs and reads their events through the Workspace RPCs, the same path as any
   Workspace chat. The coding-agent CLI can call `watchtower-ledger` tools over
   bearer-authenticated loopback HTTP or through the stdio proxy. The endpoint
   forwards read-only queries through `DbWorkerClient`. Disconnect and
   cancellation never replay a prompt. The SDK owns protocol handling; Effect
   Schema owns Watchtower's tool arguments and result contracts. Tool scopes
   default to lifetime and can differ from the current dashboard scope.
5. Cancellation and shutdown belong to the runtime that owns the work.
   Scoped fibers and finalizers release scan, harness, shell, and MCP endpoint
   resources. Closing an endpoint interrupts its in-flight worker requests.
   Expected operational failures stay typed inside Effect until a
   worker, IPC, or SDK adapter translates them. A malformed renderer result
   becomes an error state; a malformed broadcast is dropped by the tripwire.

To trace these paths in source, start with the
[worker supervisor](../src/platform/electron/workers/entry.ts),
[scan application](../src/core/application/commands/scan-ledger.ts),
[query dispatcher](../src/platform/electron/workers/query-dispatch.ts), and
[Overview query](../src/core/application/queries/overview-query.ts). The
[MCP query adapter](../src/platform/mcp/query-api.ts) forwards the SDK's
read-only tool and resource queries to the db-worker.

The renderer composition follows [ADR 0036](./adr/0036-effect-renderer-composition.md).
Window roots own bootstrap, subscriptions and disposal across React remounts.
Scope, preferences and workflow state use atoms behind feature store hooks.
Components consume domain values and commands; ESLint prevents direct imports
of atoms, registries and RPC clients outside the renderer composition root.
Query slots hold one current
request per feature, discard previous data on identity changes and retain
same-request data during refresh. Formatting reads an explicit currency
snapshot and never refetches ledger data merely to change the display symbol.

The versioned RPC implementation follows
[ADR 0037](./adr/0037-versioned-effect-rpc-boundaries.md). Shared schemas,
generated clients and an authenticated MessagePort adapter serve all application
requests and lifecycle/Coach streams, including native shell navigation, links,
Full Disk Access, notices and Orb commands/placement. The preload exposes only
the scoped RPC transport and immutable platform/version metadata. Role-specific
contracts and authenticated native owners retain beacon/panel restrictions.
Main/worker requests use the internal `WorkerRpcGroup` over the official Node
worker adapter. Each supervisor-owned worker generation has one protocol scope
and one event consumer. Application readiness follows event subscription and
ledger initialization. Success and failure watermarks keep event application
ahead of acknowledgement delivery. Worker errors carry safe typed codes rather
than SQL details or paths; renderer handlers translate those failures into their
application error contracts. The supervisor retains admission, read coalescing,
revision fencing, abort drainage and replacement without command replay. See the
[adoption plan](./plans/effect-renderer-adoption.md) for the separate renderer,
renderer/main RPC and main/worker RPC completion gates.

## Data flow

```
tool stores on disk (SQLite / JSONL / JSON)
        │  discovery: probe known paths per provider
        ▼
   extraction  : provider parsers read foreign blobs into parsed call records
        │       sealed by a shared Effect Schema: unknown keys stripped, a
        │       declared field failing its type is skipped and counted as
        │       "unparsed". A provider schema drift degrades that provider,
        │       never the whole scan.
        ▼
   session cache  : per-file fingerprints (dev/ino/mtime/size) reconcile what changed
        │
        ▼
   port-in  : per-file deltas stream into the ledger, upserted by a stable key
        │       (source_file, sessionId, dedupKey); re-ports are idempotent
        ▼
      ledger (SQLite)  : raw transcript facts, nothing materialized
        │
        ▼
   aggregation  : every view re-derives its totals at query time
```

## The ledger

The store is an **accumulating, normalized ledger** of four tables
(`ledger_source`, `ledger_call`, `ledger_turn`, `ledger_session`) holding only
what the transcripts observed: per-call facts with raw token counts and a base
cost, per-turn classification, session facts, and per-source provenance.

Because scans port _deltas_ instead of rewriting snapshots:

- The **first scan is lifetime** (epoch to now), so no file's history is ever
  stranded; later scans only touch files whose fingerprint changed
- A `modified` file is replaced atomically; a durable provider (one that
  union-merges) never loses pruned-span history
- Config changes (aliases, price overrides, currency) repaint views instantly;
  the ledger never stores a computed cost, only tokens plus base price
- Indexes support query-time reads over the accumulating local history

## The extraction seam

Every provider's parsed call record flows through one shared Effect Schema
(`packages/shared/src/schemas/providers.ts`) before it can become a cached call or a
ledger row. Effect Schema is the authority for provider, ledger, cache, and
IPC contracts. The renderer decodes incoming payloads synchronously with
Effect Schema and reports invalid payloads through its existing error state
and tripwire. One UI-only schema module remains plain TypeScript. Window-owned
Atom registries, Layers and services compose renderer workflows and native RPC
queries. React retains interaction-local state. The installed MCP SDK still uses Zod
internally; that dependency does not define Watchtower's contracts.

Scan metadata carries per-provider **unparsed** counts, so a vendor's schema
drift is visible in the UI instead of silently corrupting totals.

## The scan loop

The main process sends manual `⌘R`/`Ctrl+R` requests to the db-worker. The
worker also owns background cadence and scan lifecycle. Each scan streams
per-file deltas into SQLite and reports progress and completion to main, which
projects events to renderer lifecycle streams. Committed ledger/config changes
and reconnect snapshots invalidate active queries. There is no renderer polling
loop. Scans coalesce, a failed
background scan leaves the last-known data visible, and each scan supports
abort and per-provider progress.

## The coach surface

The **Coach & Skills** section (ADR 0017) is a chat with the user's own
coding-agent CLIs. Since ADR 0045 it runs on the Workspace stack: the
AgentDriver registry, ExecutionService and WorkspaceStore, with the Workspace
composer, timeline and agent picker, as an ephemeral chat in a hidden Coach
project. Harnesses come from the data-driven registry of one spec file per
drivable CLI (`agents/harnesses/`, ADR 0016), surfaced as Harness Connections;
model/mode selection follows the Workspace picker. A Coach chat attaches only
the in-app `watchtower-ledger` MCP server (ADRs 0019/0020): read-only access
to the full lifetime ledger, filtered by the agent itself through each tool's
optional `scope` argument, with the coaching and skill-authoring guidance
delivered by the drivers. There is ONE agent with TWO scopes (ADR 0021) — a
coaching question and a skill request are the same chat; the suggested-skill
chips on the empty state seed the composer with a prompt that asks the agent
to author a SKILL.md grounded in the ledger.

## The Effect-first backend

Effect is the composition model for effectful backend workflows in the main
process, the db-worker, and the Harness integration
([ADR 0032](./adr/0032-effect-first-backend-architecture.md)). The backend and
owned Schema migration is complete. Workflows use Effect end to end for
orchestration and effectful dependencies. Pure parsing, mapping,
aggregation, and formatting stay ordinary functions.

`effect`, `@effect/platform-node`, and `@effect/sql-sqlite-node` are pinned to `4.0.5`.
[ADR 0034](./adr/0034-effect-schema-contract-authority.md) defines contract
authority. The [adoption plan](./plans/effect-target-architecture.md#stable-ecosystem-adoption-2026-10-19)
links the stable ecosystem migration and its verification. Earlier dated entries
describe the original backend and Schema adoption.

### Current ownership

The server process owns the window RPC endpoint, harness coordination, and the
loopback ledger MCP endpoint lifecycle; the Electron shell owns windows, the
tray, previews and updates (ADR 0060). Its `MainRuntime` composes those services with HTTP,
configuration, logging, metrics, and tracing. The db-worker owns the scan
pipeline, cadence supervisor, initialized Effect/SQL graph, and single-writer
SQLite connection. It keeps database work off the server's main thread.
Ledger MCP tools and resources use the worker's read-only query operations.

The Electron root also composes `BackgroundShell` into that same runtime.
Its scoped Layer owns the tray, orb windows, IPC and display subscriptions,
and delayed visibility, readiness, reveal and peek work. Native callbacks enter
scoped fibers through Effect's `FiberMap` bridge; delays and held-request age
use the captured Clock. Quit blocks new shell activity, interrupts pending tray
acquisition and delayed work, then runtime disposal releases subscriptions and
windows. The orb and its panel are released a minute after the main window
returns, and created again the next time the app goes away. The first-close
explanation is consumed only when its panel appears. The orb receives counts of
the chats that need the user; its panel receives those chats and can answer a
request or settle a Director proposal
([ADR 0070](./adr/0070-orb-chats.md)).
Shell preferences retain their existing `shell-preferences.json` representation,
with a Schema-derived contract and typed read, decode and write failures.

Effect owns backend orchestration, service composition, typed failures,
scoped resources, fibers, schedules, and time-dependent policy. Provider IO and
session-cache IO use native Effects; pure parsing and transformations remain
plain functions. Node's SQLite driver is synchronous, so each repository
operation executes its complete transaction without Promise yields. Effect
does not make an individual SQL statement non-blocking. External Node,
Electron, SDK, and Promise APIs remain leaves at their existing boundaries.

The 23-module owned-schema baseline has no Watchtower-owned Zod contracts:
22 modules use Effect Schema and one UI-only module uses plain TypeScript.
Renderer validation is synchronous and needs no application runtime. The
official MCP SDK may retain its own Zod protocol schemas. Providers expose one
Effect discovery operation and one parser Stream. Parser, registry, cache and
file-read tests run those native operations through test adapters. Framework,
SDK and IPC adapters remain at their external boundaries.

Effect Logger, Metric, and Tracer use the existing sanitized operational-log
writer. Main and worker have separate in-memory metric registries. The worker
forwards records to main through its existing event channel. No exporter or
second logging sink is installed.

Compatibility adapters for direct callers must name those callers and state
when the adapter can be removed. Remove the adapter after its named callers use
the native API.

### Application workflows and repository boundaries

`packages/core/src/application/queries/` and `packages/core/src/application/commands/` contain
query and command workflows. They compose
focused capabilities such as `LedgerViewReads`, `LedgerSessionReads`,
`LedgerExportReads`, `LedgerIngest`, and `LedgerConfig`. Repository
implementations are focused capability layers that resolve the isolate's existing
SQL client. They do not construct a connection or an intermediate repository
runtime. Section queries and exports load the facts and live settings their calculations require in one
transaction, then pass decoded data to pure `*-calculation.ts` functions.
Application queries validate outgoing payloads with Effect Schema. MCP tools
reuse the application queries through their process's Promise adapter.

Expected operational failures stay in Effect's typed error channel until the
worker, IPC, or SDK adapter translates them. Scoped resources and fibers own
cleanup and cancellation. Runtime construction and `run*` calls belong at
composition roots and external adapters. Effect values, services, and fibers
never cross IPC.

### Configuration and platform IO

Environment configuration uses Effect Config. Main and worker startup capture
`AppPaths` for synchronous path helpers; Effect consumers read the `AppConfig`
service (`paths`, `secrets`, `features`) or operation-time Config reads. The
db-worker builds its `AppConfig` from the paths main hands it and reads secrets
from its own environment. Persisted settings, including Aliases
and Price overrides, stay in the ledger's `LedgerConfig` capability. Clock
controls time-dependent policy, allowing tests to substitute `TestClock`.

HTTP uses `effect/http`; the `CommandRunner` port uses
`effect/process` with the official Node spawner. Main and worker supply the
FileSystem, Path, and process services through `NodePlatformLive`. Standalone
auth probing uses an explicit adapter over the same default layers. Skills saves
and protected exports, cache persistence and refresh locks use FileSystem.
Export symlink inspection retains a native no-follow leaf because the portable
stat API follows links. Cache fingerprinting retains native numeric stat fields
to preserve the existing persisted representation. Each noncancellable file
operation settles before interruption completes. Polling sleeps remain
interruptible. See
[ADR 0035](./adr/0035-official-effect-platform-implementations.md).
Synchronous discovery helpers may use `node:fs`;
effectful, streamed, retryable, or scope-owned file work goes through an owned
capability. Provider discovery and parser streams compose in the scan fiber.

Provider and parser types declare their service requirements. Providers without
a filesystem dependency retain their narrower types; the scan registry composes
providers that need FileSystem with the worker's existing platform layer.
`jsonl-parser.ts` owns pure string and Buffer scanning, while
`cache-refresh-coordinator.ts` owns refresh locking, authoritative reload,
read-only fallback and release. The parser retains canonical assembly and shared
deduplication.

The session, Codex and Cursor cache writers publish through `writeFileAtomic`,
which stages, syncs and closes a file before the rename. Expected filesystem close
failures stay typed, and `cache-failure.ts` decides which of them existing cache
fallbacks recover from. Operation failures,
unexpected release defects and interruption keep their causes. Native handle
tests check `EBADF` after close and before rename.

HTTP callers consume status and an Effectful JSON decoder from one HttpClient
implementation. The deadline covers response headers. Body decoding follows
the status check, and caller cancellation applies to both phases. Retries cover
transient request and successful-body transport failures together. JSON syntax
and schema failures do not retry; status and decode fallbacks stay with callers.

ESLint uses the official Effect plugin for subpath imports and a TypeScript
resolver for repository import boundaries. The separate `lint:effect` gate
uses official semantic diagnostics on the node, web, and test projects. Positive
and negative fixtures check floating Effects and Effects returned from plain
Vitest callbacks.
Application runtime ownership remains a repository rule. Effect-aware tests use
`@effect/vitest`; specialized virtual-clock windows and real-time hang bounds
remain where they test cancellation or retries.

### Harness settings and maintenance

Harness Settings (enablement, binary path, launch arguments, environment, model
preferences and custom models) are owned by the main process, because detection,
the connection catalog and spawn all run there. They persist in
`harness-settings.json` under the user data directory. Sensitive environment
values are encrypted with Electron `safeStorage` behind the `SecretCipher` port,
and they come back to the renderer only redacted. The renderer reads and writes
them through the `harnessSettings:*` RPC group. Harness maintenance (version
advisories and the gated update runner) and app update status follow the same
pattern through `harnessMaintenance:*` and `updates:*`, with lifecycle events
keeping each window current. See
[ADR 0048](./adr/0048-harness-settings-and-maintenance.md) and, for the app's own
updates, [ADR 0061](./adr/0061-background-update-downloads.md).

## Architecture decisions

Key decisions are recorded as ADRs in [`docs/adr`](./adr) and referenced
inline in the code. The most relevant ones:

- [ADR 0002: the ledger is an accumulating store of raw facts; every view is a query-time derivation](./adr/0002-accumulating-ledger-query-time-aggregation.md)
- [ADR 0003: shared Effect Schema contracts and extraction that tolerates provider drift](./adr/0003-shared-zod-schemas-extraction-seam.md)
- [ADR 0004: lifetime delta scans and the single `store:changed` refetch trigger; worker ownership follows ADR 0023](./adr/0004-lifetime-delta-scans-single-refetch-trigger.md)
- [ADR 0005: sandboxed renderer, a typed IPC surface, a frozen wire contract, and a renderer-side tripwire](./adr/0005-sandboxed-renderer-ipc-tripwire.md)
- [ADR 0009: USD-anchored store; currency conversion only at the display/export boundary](./adr/0009-usd-anchored-fx-boundary.md)
- [ADR 0012: local-first privacy and user-initiated updates](./adr/0012-local-first-privacy-manual-updates.md)
- [ADR 0015: cross-platform packaging and CI](./adr/0015-cross-platform-packaging-and-ci.md)
- [ADR 0016: data-driven harness registry and the ACP runtime seam](./adr/0016-data-driven-harness-registry.md)
- [ADR 0017: unified Coach & Skills section](./adr/0017-unified-coach-skills-section.md)
- [ADR 0018: ACP-real harness spec and progressive model/mode selection](./adr/0018-acp-real-harness-spec-and-progressive-selection.md)
- [ADR 0019: in-app ledger MCP server and per-conversation temp workspace](./adr/0019-in-app-ledger-mcp-and-temp-workspace.md)
- [ADR 0020: ledger MCP on the official SDK and shared seam](./adr/0020-ledger-mcp-on-official-sdk-and-shared-seam.md)
- [ADR 0021: one coach agent, two scopes — build-skill deleted, skills crafted conversationally](./adr/0021-single-coach-agent-two-scopes.md)
- [ADR 0025: ledger MCP HTTP fallback for stdio-rejecting harnesses](./adr/0025-ledger-mcp-http-fallback-for-stdio-rejecting-harnesses.md)
- [ADR 0026: pooled ledger MCP sidecar for stdio-rejecting harnesses](./adr/0026-pooled-ledger-mcp-sidecar.md)
- [ADR 0027: app-scoped local ledger MCP and startup controls](./adr/0027-app-scoped-local-ledger-mcp.md)
- [ADR 0030: original Coach harness adoption; scope superseded by ADRs 0032 and 0034](./adr/0030-effect-for-harness-management.md)
- [ADR 0031: version the local ledger schema with SQLite migrations](./adr/0031-versioned-ledger-migrations.md)
- [ADR 0032: Effect as the composition model for backend workflows](./adr/0032-effect-first-backend-architecture.md)
- [ADR 0034: Effect Schema as the contract authority](./adr/0034-effect-schema-contract-authority.md)
