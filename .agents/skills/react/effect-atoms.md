# Effect atoms instead of useEffect/useState

Watchtower keeps shared renderer state in Effect v4 atoms (`effect/reactivity/*`, `@effect/atom-react` 4.0.5), one registry per window.
Read this before you write `useEffect` or `useState` for remote data, derived values, IPC subscriptions, async commands, polling, debouncing or state shared by two components.
It covers the mental model, the component/hook boundary, a decision table, verified patterns, migrations of real repo code, and the cases where React state is still correct.
Every atom snippet below typechecked against `tsconfig.web.json` (Effect 4.0.5). For general effect hygiene see effects.md; for render purity see state-and-purity.md.

## Mental model

- **An atom is a description, not a value.** Define it once at module level. Values live in the window registry (`apps/desktop/src/renderer/platform/renderer-runtime.ts`, `AtomRegistry.make`), provided only by `apps/desktop/src/renderer/app/renderer-root.tsx`. `useAtomValue` is `useSyncExternalStore` over that registry: tear-free, render-pure.
- **Kinds.** `Atom.make(value)` writable state; `Atom.make(get => …)` / `Atom.readable` derived; `runtime.atom(Effect | get => Effect)` gives `AsyncResult<A, E>`; `runtime.atom(Stream)` gives the latest element; `runtime.fn<Arg>()(…)` is a command whose value is the `AsyncResult` of the last run; `Atom.writable(read, write)` is a command/lens; `Atom.family(key => atom)` memoizes one atom per key.
- **AsyncResult** is `Initial | Success | Failure`, each with `waiting`. A refresh keeps the old value with `waiting: true`; `Failure` keeps `previousSuccess`. Stale-while-revalidate needs no extra state.
- **Lifetime = subscribers.** A node lives while something reads or mounts it. When the last reader leaves, its fiber is interrupted, its stream closed, its `get.addFinalizer` callbacks run. That is your effect cleanup.
- **This registry has no `defaultIdleTTL`.** `renderer-runtime.ts` passes only `initialValues`, so a non-keepAlive atom is dropped right after its last reader unmounts: tab switch = refetch, `Atom.make('')` = reset. Choose `Atom.keepAlive`, `Atom.setIdleTTL` or query `timeToLive` at definition time.
- **Invalidation is by reactivity key.** Queries carry `reactivityKeys` (repo keys: `'ledger'`, `'pricing'`); `Reactivity.invalidate(keys)` in the same runtime refreshes them. Main-process `store:changed`/`config:changed` already invalidate per window; there is no renderer polling by design (`docs/architecture.md`, "no renderer polling").

## Layering rule (ADR 0036)

**Components consume feature store hooks; atoms live behind them.** A `.tsx` file imports `use-*-store.ts` / `*-hooks.ts` / `hooks.ts` and renders plain data, `Remote<V>` reads and commands. Atoms go in `atoms.ts` / `*-atoms.ts`; `useAtomValue`, `useAtomSet`, `RegistryContext`, `ApplicationClient`, `useRemote` live only in `.ts` hook modules.
**Why:** a component holding an atom bypasses window pinning and slot identity; the hook is the one place that controls subscription granularity and query lifetime.
Lint: `import-x/no-restricted-paths` + `no-restricted-syntax` in the `.tsx` block of `eslint.config.mjs` (bans `@effect/atom-react` and `effect/reactivity/*`), locked by `tests/lint-boundaries.test.ts`.

**Hooks subscribe narrowly and never mirror.** Read only the atoms callers need and return them. No copying an atom value into `useState`, no second store, no generic store factory.
**Why:** a mirror lags one render and races invalidation (this was most of the old `react-hooks/set-state-in-effect` baseline).
Lint: `react-hooks/set-state-in-effect` (error) and `react-you-might-not-need-an-effect/no-derived-state` catch the copy-in-effect form only.

**Window-wide side effects belong to the root or a pinned atom.** Bootstrap, main-process event streams, preference hydration run in `initializeRendererWindow` / `renderer-root.tsx` or in Effect atoms mounted with `pinWindowAtom` (`apps/desktop/src/renderer/platform/hooks/use-remote-query.ts`, released by `releaseWindowQueries` on dispose).
**Why:** survives StrictMode double-mount and section remounts; disposed exactly once.
Lint: `watchtower-effect/no-run-outside-composition-root` (error) for imperative `Effect.run*`; `watchtower-effect/no-async-effect` (error) for async work inside an effect; the rest by hand.

## Decision table

| About to write | Do instead |
|---|---|
| `useEffect(() => { load().then(setData) }, [])` | Query atom (`ApplicationClient.query` or `createRpcQuerySlot`), read in the hook, return `remoteOf(result)` (a `Remote<V>`) |
| Refetch when a prop/id changes, `let active` flag | `Atom.family((id: string) => query)` + idle atom for `null`; or an Effect atom that `get`s a source atom |
| `loading` / `error` / `data` useStates | The `AsyncResult` folded once: `remoteOf` → `Remote<V>` rendered with `<RemoteBoundary>`; `remoteOfWith` when the view branches on a typed failure |
| `useMemo`/effect computing from atom data | Derived atom: `Atom.readable(get => …)`, `Atom.mapResult` |
| `pending` state + `lock` ref + try/finally | `runtime.fn` atom; `pending = result.waiting`; `useAtomSet(fn, { mode: 'promise' })` only when the caller sequences |
| `setRevision(r => r + 1)` after a write | `reactivityKeys` + `Reactivity.invalidate` / `Reactivity.mutation`, or the slot's `refreshAtom`, or `useAtomRefresh` |
| `useState` + `useEffect` hydrating from `localStorage` | `persistedAtom(key, schema, initial)` (`platform/atoms/persisted.ts`) |
| `useEffect` subscribing to IPC/main events | `runtime.atom(Stream…)` (latest) or `Stream.scan` (accumulate); keep alive with `useAtomMount` / `pinWindowAtom` |
| `setInterval` polling, focus listener | `Atom.withRefresh('30 seconds')`, `Atom.refreshOnWindowFocus`, or `Stream.fromEffectSchedule` |
| `setInterval(() => setNow(Date.now()))` per row | One ticking `nowAtom` (`get.setSelf` + `get.addFinalizer`) + derived family |
| `setTimeout` debounce of an input | `Atom.debounce(textAtom, ms)`; the query derives from the debounced atom |
| Context + useState shared by siblings | `Atom.keepAlive(Atom.make(initial))` + `Atom.writable` command atoms |
| `useEffect(() => select(prop))` pushing props into atoms | Derive the request atom from source atoms, or key a family by the prop |
| `registry.get(atom)` inside `useMemo`/render | `useAtomValue` or a derived atom |
| Data must survive unmount / tab switch | `Atom.keepAlive`, `keepAliveFamily`, `Atom.setIdleTTL(d)`, query `timeToLive` |

## Patterns

Imports used below (barrel `effect` is banned by `effect/no-import-from-barrel-package`):

```ts
import { RegistryContext, useAtom, useAtomMount, useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import * as Reactivity from 'effect/reactivity/Reactivity'
import * as Schedule from 'effect/Schedule'
import * as Stream from 'effect/Stream'
import { useContext, useEffect } from 'react'

import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc.js'
import { pinWindowAtom, remoteOf, useRemote } from '@/renderer/platform/hooks/use-remote-query.js'

// Feature runtime: copy verbatim (`ApplicationClient.runtime.factory` in delegation/delegation-atoms.ts)
const featureRuntime = ApplicationClient.runtime.factory(get =>
  Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer),
)
```

**P1. Scoped analytical reads go through an RpcQuerySlot.** Build the slot with `createRpcQuerySlot({ key, query })` (`apps/desktop/src/renderer/platform/atoms/rpc-query.ts`) and read it with `useRemote(slot, request | null, retain?, key?)` (`use-remote-query.ts`), which returns a `Remote<V>` (`platform/lib/remote.ts`: `Loading | Ready{data, refreshing, staleError} | Failed{error}`). Pass `null` to stay lazy. The slot holds one request identity: a new key hides old data, same-key refresh keeps it, superseded responses never land, and by default the slot is pinned for the window. A slot constant is named `*Slot` (`overviewSlot`, `pricingAliasesSlot`, `workspaceTaskSlot`). Every view reads `Remote<V>`: render it with `<RemoteBoundary>`, show the error beside content that renders without the data with `<RemoteNotice>`, or read `remoteData` / `remoteErrorMessage` (`platform/lib/remote.ts`); a command atom's error message is `resultErrorMessage(result)`. A nullable payload (`V | null`, where null means not ready yet) goes through `remoteNonNull(remote, missing?)` so the view gets `Remote<V>`.
**Why:** hand-rolled fetch-in-effect shows the previous scope's data under the new scope and misses `store:changed` invalidation.
```ts
// features/overview/overview-atoms.ts
const applicationOverviewQuery: OverviewQuery = (scope, selectionId) =>
  ApplicationClient.query('overview:query', { scope }, { serializationKey: selectionId, reactivityKeys: ['ledger', 'pricing'] })
export const { overviewSlot } = createOverviewAtoms() // createRpcQuerySlot({ key: keyOfScope, query })

// features/overview/use-overview-store.ts
export function useOverviewStore() {
  const scope = useOverviewScope()
  return { overview: remoteNonNull(useRemote(overviewSlot, scope, undefined, keyOfScope)) } // Remote<OverviewPayload>
}

// features/overview/OverviewView.tsx
<RemoteBoundary remote={overview} loading={<OverviewSkeleton />}>{payload => <OverviewContent payload={payload} />}</RemoteBoundary>
```
Workspace queries use `useWorkspaceQuery` (`apps/desktop/src/renderer/features/workspace/hooks.ts`), which adds the subscription lifetime and side-chat slot overrides; per-entity workspace reads (`useWorkspaceSidebarTasks`, `useWorkspaceChatReferenceTask`) call `useRemote` with their own `retain` function and return `Remote<V>`.
Lint: none — check by hand.

**P2. Per-entity reads are families keyed by primitives, with an idle atom for "none".** Key by branded id or canonical string. For an optional id, pick a module-level idle atom instead of a conditional hook. When the two branches differ in error type, annotate the variable with a shared `Atom.Atom<AsyncResult<…>>` type (`connection-hooks.ts` `InspectionAtom`).
**Why:** keys are compared structurally and hashed once; an object mutated after the call, a function or a class instance breaks lookups or creates a node per render.
```ts
// delegation/delegation-atoms.ts
export const delegationListAtom = Atom.family((parentTaskId: TaskId) =>
  ApplicationClient.query('delegation:list', { parentTaskId }, { serializationKey: `delegations:${parentTaskId}` }),
)
export const emptyDelegationListAtom = Atom.make(AsyncResult.success<DelegationList>({ items: [], truncated: false }))

// hook
export function useDelegations(parentTaskId: TaskId | null) {
  return remoteOf(useAtomValue(parentTaskId === null ? emptyDelegationListAtom : delegationListAtom(parentTaskId)))
}
```
Session cache per key: `keepAliveFamily` (`apps/desktop/src/renderer/features/workspace/model-picker/inspection-family.ts`), used by `connectionInspectionAtom` (`connection-atoms.ts`).
Lint: none — check by hand.

**P3. When the parameter is already global state, derive; do not push.** Read dependencies synchronously at the top of the atom body. A dependency change interrupts the running fiber and re-runs.
**Why:** `useEffect(() => setRequest(x), [x])` renders once with the old request (an `Initial` flash) and adds an ordering bug.
```ts
export const focusedConnectionAtom = Atom.keepAlive(Atom.make<string | null>(null))
export const focusedInspectionAtom = featureRuntime.atom(get => {
  const connectionId = get(focusedConnectionAtom)
  return connectionId === null
    ? Effect.succeed(null)
    : Effect.flatMap(ApplicationClient, rpc => rpc('workspace:inspectConnection', { connectionId }))
})
```
Need the previous value inside the body: `get.self<AsyncResult…>()` (`apps/desktop/src/renderer/features/compare/compare-atoms.ts`).
Lint: none — check by hand.

**P4. Derived values are atoms, computed once for every reader.** `Atom.readable(get => …)` or `Atom.mapResult(source, f)`. A cheap field pick may use `useAtomValue(atom, a => a.count)`; anything that allocates (filter/map/sort) goes in a derived atom.
**Why:** an allocating selector or `useMemo` per component recomputes per reader and hands out a new identity on every source change.
```ts
export const connectionsAtom = ApplicationClient.query('workspace:listConnections', {}, {
  serializationKey: 'connections',
  timeToLive: '5 minutes', // idle cache after the last reader leaves
})
export const connectionCountAtom = Atom.mapResult(connectionsAtom, list => list.items.length)
export const connectionIdsAtom = Atom.readable(get =>
  Option.match(AsyncResult.value(get(connectionsAtom)), { onNone: () => [], onSome: list => list.items.map(i => i.connectionId) }),
)
```
Repo precedents: `overviewScopeAtom` (`apps/desktop/src/renderer/platform/atoms/scope-atoms.ts`), `unpricedModelsAtom` / `pricedModelsAtom` in `features/models/pricing-atoms.ts`.
Lint: `react-hooks/use-memo` only checks useMemo shape; placement by hand.

**P5. Fold AsyncResult in the hook, render plain data in the component.** Components cannot import `effect/reactivity`, so the hook returns plain data. Use the repo folds first: `remoteOf` (`use-remote-query.ts`; `AsyncResult` → `Remote<V>`, a failed refresh keeps the old value as `staleError`, `RpcClientError` reads as "Reconnecting"), rendered with `<RemoteBoundary>` (`components/blocks/RemoteBoundary.tsx`), or with `<RemoteNotice remote>` beside content that renders without the data (a settings pane showing its controls while the read loads). When the view branches on more than the message (an RPC failure code), give the `Remote` its own tagged error: `Remote<V, E extends RemoteError>`, folded with `remoteOfWith(result, describe)` (`use-remote-query.ts`), which keeps the same stale-data rules. A command's pending state is `result.waiting` (`useWorkspaceCommand` in `workspace/hooks.ts`) or an `isolatedCommand` in-flight count (`platform/atoms/rpc-command.ts`).
**Why:** three useStates for loading/error/data drift apart and miss `waiting`, and a hand-rolled `{ status: 'loading' | 'error' | 'ready' }` union is a second `Remote` that `<RemoteBoundary>` cannot render.
```ts
// workspace/right-panel/use-checkout-inspection.ts
/** Why a checkout read failed: the displayable message, and the RPC failure code the view can branch on. */
export interface InspectionFailure extends RemoteError {
  readonly _tag: 'InspectionFailure'
  readonly code: CheckoutInspectionRpcError['code'] | null // null for transport and unexpected failures
}
export type InspectionRemote<Value> = Remote<Value, InspectionFailure>

export function inspectionRemote<Value>(result: AsyncResult.AsyncResult<Value, unknown>): InspectionRemote<Value> {
  return remoteOfWith(result, failure => describeInspectionFailure(Cause.squash(failure.cause)))
}

export function useCheckoutDirectory(scope: CheckoutScope, path: string): InspectionRemote<DirectoryListing> {
  return inspectionRemote(useAtomValue(checkoutDirectoryQueryAtom(JSON.stringify({ ...scope, path, includeIgnored: true }))))
}

// the component renders it like any Remote, and branches on the code where it matters
const listing = useCheckoutDirectory(scope, path)
const missing = remoteError(listing)?.code === 'path-not-found'
```
`describeInspectionFailure` maps a `CheckoutInspectionRpcError` to its code and fixed message and an `RpcClientError` to `kind: 'disconnected'`. In the hook, `AsyncResult.match(r, { onInitial, onFailure, onSuccess })`, `onErrorTag(tag, f)` and `AsyncResult.all([a, b])` are there for folds that are not a `Remote`.
Lint: none — check by hand.

**P6. Commands are fn atoms; pending and error come from their result.** Define with `featureRuntime.fn<Arg>()(…)` or `ApplicationClient.mutation(tag)` + `get.setResult`. Pin for the window when the command must survive section navigation (`docs/development.md`: `keepAlive` alone does not mount an async atom). Use `{ mode: 'promise' }` only when the caller awaits to toast or navigate, and catch the rejection.
**Why:** a `lock` ref + `useState(pending)` + try/finally duplicates `waiting`, and an unpinned command is interrupted when its pane unmounts.
```ts
export const refreshPricingAtom = featureRuntime.fn<void>()(() =>
  Effect.gen(function* () {
    const rpc = yield* ApplicationClient
    const result = yield* rpc('pricing:refresh', undefined)
    yield* Reactivity.invalidate(['pricing']) // every query with key 'pricing' refetches
    return result
  }),
)

export function useRefreshPricing() {
  const registry = useContext(RegistryContext)
  useEffect(() => {
    pinWindowAtom(registry, refreshPricingAtom) // idempotent per registry; the sanctioned effect
  }, [registry])
  const [result, refresh] = useAtom(refreshPricingAtom)
  return {
    refresh: () => refresh(),
    pending: result.waiting,
    error: Option.getOrNull(AsyncResult.error(result)),
    reset: () => refresh(Atom.Reset),
  }
}
```
A second call interrupts the first unless the fn has `{ concurrent: true }`. Independent concurrent commands that must not share a result use `() => runtime.fn(…)` factories called through `useWorkspaceOperation` (`delegation/delegation-atoms.ts`, `pull-requests/atoms.ts`). Existing shapes: `useWorkspaceCommand` (`workspace/hooks.ts`), `features/models/use-pricing-store.ts`. To fold typed failures into a return value, wrap with `Effect.result` (`features/settings/capability-atoms.ts`).
Lint: none — check by hand.

**P7. Refresh after writes by key or by slot, never by a React counter.** Queries declare `reactivityKeys`; writers call `Reactivity.invalidate(keys)` inside the same runtime, or set a slot's `refreshAtom` (`capability-atoms.ts`: `get.registry.set(mcpStatusSlot.refreshAtom, undefined)`). A manual refresh button is `useAtomRefresh(atom)`. For a custom Effect atom, attach keys with the window runtime: `runtime.withReactivity(keys)(atom)` or `ApplicationClient.runtime.factory.withReactivity` (`compare/atoms.ts`).
**Why:** the global `Atom.withReactivity` / `Atom.runtime` bind a different Reactivity instance; invalidations from `ApplicationClient` never reach them.
```ts
import { runtime } from '@/renderer/platform/renderer-runtime.js'
export const settingsInfoAtom = runtime.withReactivity(['ledger'])(
  ApplicationClient.runtime.atom(Effect.flatMap(ApplicationClient, rpc => rpc('settings:info', undefined))),
)
```
Lint: none — check by hand (`grep -n "Atom.withReactivity\|Atom.runtime" apps/desktop/src/renderer` should stay empty).

**P8. IPC and main-process events are Stream atoms.** `featureRuntime.atom(Stream…)` exposes the latest element; `Stream.scan(() => init, f)` accumulates (the initial value is a thunk in Effect 4). The stream starts with the first reader and is interrupted with the last. Background streams with no visible reader are mounted at the root: `subscribeToNavigation` (`apps/desktop/src/renderer/platform/subscribe.ts`), `workspaceSubscriptionAtom` pinned in `workspace/hooks.ts`; reconnect/snapshot handling is `runRoleLifecycle` (`apps/desktop/src/renderer/platform/lib/rpc-events.ts`).
**Why:** `useEffect(() => { const off = on(cb); return off })` + setState drops events between unmount and remount, double-subscribes under StrictMode, and cannot be shared.
```ts
export const shellEventCountAtom = featureRuntime.atom(
  Stream.unwrap(Effect.map(ApplicationClient, rpc => rpc('shell:events', undefined))).pipe(
    Stream.scan(() => 0, (count: number) => count + 1),
  ),
)
export function useShellEventCount() {
  useAtomMount(shellEventCountAtom)
  return Option.getOrElse(AsyncResult.value(useAtomValue(shellEventCountAtom)), () => 0)
}
```
A stream RPC passed to `ApplicationClient.query` becomes a pull atom (chunks), not "latest value"; use `runtime.atom` for latest.
Lint: none — check by hand.

**P9. Timers live in atoms, scoped to readers.** Prefer authoritative events. If polling is unavoidable, attach it to the query atom; it runs only while someone reads it, so render the reader only when visible instead of passing `visible` into deps.
**Why:** `setInterval` per hook instance multiplies timers, and each owns a separate revision counter.
```ts
export const connectionInspectionPolledAtom = Atom.family((connectionId: string) =>
  featureRuntime
    .atom(Effect.flatMap(ApplicationClient, rpc => rpc('workspace:inspectConnection', { connectionId })))
    .pipe(Atom.withRefresh('30 seconds'), Atom.refreshOnWindowFocus, Atom.setIdleTTL('5 minutes')),
)
// polling as a stream instead of a refresh loop
export const connectionsPolledAtom = featureRuntime.atom(
  Stream.fromEffectSchedule(Effect.flatMap(ApplicationClient, rpc => rpc('workspace:listConnections', {})), Schedule.spaced('5 seconds')),
)
// one shared clock for every row
export const nowAtom = Atom.readable(get => {
  const id = window.setInterval(() => get.setSelf(Date.now()), 1000)
  get.addFinalizer(() => window.clearInterval(id))
  return Date.now()
})
export const elapsedMsAtom = Atom.family((since: string) => Atom.readable(get => Math.max(0, get(nowAtom) - Date.parse(since))))
```
Lint: none — check by hand.

**P10. Debounce with `Atom.debounce`, shared UI state with keepAlive + writable commands.** The input binds to the raw atom; requests follow the debounced one.
**Why:** a `setTimeout` in an effect leaks on fast unmount and every consumer debounces separately; Context + useState re-renders the whole subtree.
```ts
// platform/atoms/search-atoms.ts, consumed by usePaletteSearch (platform/hooks/use-search.ts)
const searchTextAtom = Atom.keepAlive(Atom.make(''))
const debouncedSearchTextAtom = Atom.debounce(searchTextAtom, 180)

// platform/atoms/palette-atoms.ts
export const paletteOpenAtom = Atom.keepAlive(Atom.make(false))
export const togglePaletteAtom = Atom.writable(
  get => get(paletteOpenAtom),
  context => context.set(paletteOpenAtom, !context.get(paletteOpenAtom)),
)
```
Several writes that must notify once: `Atom.batch(() => { … })` (`apps/desktop/src/renderer/app/reset-ledger.ts`).
Lint: none — check by hand.

**Lifetime cheat sheet.** App-wide UI state, selections, preferences: `Atom.keepAlive`. Per-entity cache across tab switches: `keepAliveFamily`, `Atom.setIdleTTL`, query `timeToLive`. Streams, timers, polling, screen-only reads: default auto-dispose. Background work with no reader, admitted commands: `pinWindowAtom`. Never `keepAlive` a stream or timer you expect to stop.

## Migrations from this repo

**M1. Per-row clock** — `apps/desktop/src/renderer/features/workspace/timeline/use-elapsed.ts` (was one `setInterval` per row with a sync `setNow` in the effect; now a per-hook clock behind `useSyncExternalStore`. The shared `nowAtom` below is the next step if many rows tick at once).
```ts
// BEFORE
const [now, setNow] = useState(() => Date.now())
useEffect(() => {
  if (!active) return
  setNow(Date.now())
  const id = window.setInterval(() => setNow(Date.now()), TICK_MS)
  return () => window.clearInterval(id)
}, [active])

// TODAY: useElapsedMs(since: string | null, active: boolean): number | null, a per-hook clock behind useSyncExternalStore
// NEXT (hook): nowAtom/elapsedMsAtom from P9; render the reader only while active
export function useElapsedMs(since: string): number {
  return useAtomValue(elapsedMsAtom(since))
}
```

**M2. Pull request reads and refresh** — done in `apps/desktop/src/renderer/features/workspace/pull-requests/`. It used to be a query effect keyed by a `revision` counter, fn atoms used as queries, and `usePullRequestRefresh` with a 30 s `setInterval`, a `focus` listener and `setRevision`. Now each read is a family keyed by the request's JSON and tagged with reactivity keys, and refresh is invalidation:
```ts
// pull-requests/atoms.ts: one read per request, tagged with the shared key and its checkout's key
function pullRequestReads<Request extends Parameters<typeof pullRequestsKey>[0], A, E>(
  read: (request: Request) => Effect.Effect<A, E, RuntimeServices>,
): (key: string) => PullRequestReadAtom<A> {
  return Atom.family((key: string): PullRequestReadAtom<A> => {
    const request = JSON.parse(key) as Request
    return windowRuntime.withReactivity([PULL_REQUESTS_KEY, pullRequestsKey(request)])(runtime.atom(read(request)))
  })
}
export const pullRequestListQueryAtom = pullRequestReads((request: PullRequestInput<'pull-requests:list'>) =>
  Effect.flatMap(ApplicationClient, client => client('pull-requests:list', request)),
)

// pull-request-refresh-atoms.ts: refresh = invalidate the checkout's key; polling is a Stream atom
const refreshPullRequestsAtom = refreshRuntime.fn<string>()(key => Reactivity.invalidate([key]))
const pullRequestPollAtom = Atom.family((key: string) =>
  refreshRuntime.atom(
    Stream.merge(sources.ticks, sources.windowFocus).pipe(
      Stream.filter(() => sources.documentVisible()),
      Stream.runForEach(() => Reactivity.invalidate([key])),
    ),
  ),
)

// use-pull-requests.ts: the poll runs only while the view is visible
export function usePullRequestRefresh(scope: Pick<CheckoutScope, 'projectId' | 'checkoutId'>, visible: boolean) {
  const key = pullRequestsKey(scope)
  useAtomMount(visible ? pullRequestPollAtom(key) : idlePollAtom)
  const refresh = useAtomSet(refreshPullRequestsAtom)
  return () => refresh(key)
}
```
The sources (`ticks`, `windowFocus`, `documentVisible`) are injected through `createPullRequestRefreshAtoms` so tests drive them without timers. Checkout inspection reads follow the same key scheme (`right-panel/checkout-refresh-atoms.ts`: `checkoutInspectionKey`, `runCheckoutCommand` = `Reactivity.mutation`), and every inspection read is tagged with its checkout's key, including the diff view's batched patch reads (`right-panel/diff-patch-atoms.ts`) and the file explorer's directory refresh; there is no revision counter. Pull request writes count their in-flight runs per pull request (`pull-requests/pull-request-writes.ts`).

**M3. Imperative read in render + reconcile effect** — done in `apps/desktop/src/renderer/features/compare/`: `effectiveCompareSelectionAtom` is an `Atom.readable(get => reconcile(get(compareSelectionAtom), AsyncResult.value(get(compareSlot.resultAtom))))`; the hook reads it, the user's choice stays in `compareSelectionAtom`, nothing is written back. The BEFORE shape to avoid: `registry.get(...)` inside `useMemo` (not subscribed) plus an effect writing the selection atom from the payload.

**M4. Device panel** — `apps/desktop/src/renderer/features/workspace/devices/use-workspace-devices.ts`: five useStates, latest-ref effect, `mounted` ref, 5 s `setInterval`, `lock` ref + `pending`, hand-written localStorage. After: list query with `Atom.withRefresh('5 seconds')` read only by the visible panel (P9); commands as fn atoms that refresh the list on success (P6, `pending = result.waiting`); selection as a keepAlive family keyed by `JSON.stringify([ownerKey, tabId])`, persisted from its writable.

**M5. Ref-tracked refresh** — `apps/desktop/src/renderer/features/workspace/connections/connection-hooks.ts` (`seenList` variable + effect calling `registry.refresh` when the list key changes). After: the inspection atom `get`s a list-key atom so it re-runs by dependency.

## Anti-patterns

1. **Atoms created in render or hooks** (`useAtomValue(Atom.make(…))`, `useMemo(() => runtime.atom(…))`). New node per render → refetch loop, leaked fibers. `no-restricted-syntax` bans `Atom.*` constructors inside components and `use*` functions. Module level, `Atom.family`, or `ScopedAtom.make` (import `@effect/atom-react/ScopedAtom`) per subtree. The `() => runtime.fn(…)` factories are for one-shot imperative calls, never render reads.
2. **Unstable family keys**: functions, atoms, DOM nodes, class instances, objects mutated after the call. Use ids or canonical strings (`keyOfScope`, `paletteSearchKey`).
3. **Copying atoms into useState** via `registry.subscribe` or `useEffect(() => setX(v), [v])`. Read with `useAtomValue` or derive.
4. **`registry.get` in render**. Not subscribed → stale UI. Imperative `get` belongs in handlers, `Atom.writable` writes, and fn bodies.
5. **Missing keepAlive on shared state** (resets on route unmount, no idle TTL here) and **keepAlive on streams/timers** (never stops).
6. **`Effect.runPromise` / `runFork` in hooks or handlers.** Loses the window runtime, Reactivity, interruption and the AsyncResult. Use `runtime.fn`.
7. **Global `Atom.runtime` / `Atom.withReactivity` / a second `AtomRegistry.make` or `RegistryProvider` in features.** Separate MemoMap and Reactivity; only `renderer-runtime.ts` / `renderer-root.tsx` own them. Tests use `createRendererRuntimeOwner()` (`renderer-runtime.ts`).
8. **Revision counters and refresh flags in React state.** Use `useAtomRefresh`, slot `refreshAtom`, `Reactivity.invalidate`, `Atom.withRefresh`.
9. **`loading`/`pending`/`error` useStates, `lock` refs, `mounted` refs around atom calls.** The result already has `Initial`, `waiting`, `Failure`; unmount already interrupts.
10. **`mode: 'promise'` everywhere.** Only to sequence a toast/navigation; otherwise render from `useAtom(fn)`. It rejects with a squashed cause: catch it.
11. **Writing derived data back into source atoms from effects.** Compute an effective value in a derived atom.
12. **`get(atom)` after an async boundary.** Read dependencies at the top of the body; `get.once` for non-reactive reads, `get.result(atom)` to await another result atom inside an Effect.
13. **Listeners or timers in a readable atom without `get.addFinalizer`.**
14. **Conditional hooks for optional ids.** Use an idle atom (`emptyDelegationListAtom`, `idleConnectionInspectionAtom`).
15. **Allocating selectors** `useAtomValue(atom, a => a.filter(…))`. Derived atom instead.
16. **New `useEffect(() => select(request))` bridges.** `useRemote` (`use-remote-query.ts`, with its `retain` function) is the sanctioned one; new code derives the request atom or keys a family.

## When useState/useEffect is still right

- **Local, ephemeral, unshared UI state**: hover, open/closed of one popover, an input draft before submit, editing flags, a "copied" flash. useState/useReducer (ADR 0036: "React retains rendering and interaction-local state"). Promote to an atom the moment a second component, a window, persistence or remount survival needs it.
- **Imperative DOM and widgets**: focus, scroll, measuring, `ResizeObserver`, mounting xterm/CodeMirror/pdf.js. useEffect/useLayoutEffect with cleanup; see effects.md.
- **Non-RPC async with abort**: file bytes, pdf.js documents (`usePdfDocument` in `right-panel/file-previews/use-pdf-preview.ts`). An effect with `AbortController` is acceptable; RPC is not. No `async`/`.then` inside the effect callback (`no-async-effect`): call a module-level function that returns its cancel.
- **Pinning**: `useEffect(() => { pinWindowAtom(registry, atom) }, [registry])` is the sanctioned atom-lifetime effect.
- **A third-party store outside Atom**: `useSyncExternalStore` with a stable snapshot (`terminal/terminal-command-queue.ts`, `right-panel/use-code-worker-status.ts`).
- **Notifying a parent about a change from an external source** (terminal status, browser title): an effect calling a `useEffectEvent` callback. See effects.md.

## Sources

- https://react.dev/learn/you-might-not-need-an-effect
- https://react.dev/learn/synchronizing-with-effects
- https://react.dev/reference/react/useSyncExternalStore
- https://react.dev/learn/reusing-logic-with-custom-hooks
- `docs/adr/0036-effect-renderer-composition.md` (supersedes the runtime parts of ADR 0011), `docs/adr/0014-tanstack-router-navigation.md`
- `docs/development.md`, `docs/architecture.md`, `docs/plans/effect-renderer-adoption.md`
- `apps/desktop/src/renderer/platform/renderer-runtime.ts`, `apps/desktop/src/renderer/app/renderer-root.tsx`, `apps/desktop/src/renderer/platform/lib/application-rpc.ts`, `apps/desktop/src/renderer/platform/lib/atom-rpc.ts`
- `apps/desktop/src/renderer/platform/lib/remote.ts`, `apps/desktop/src/renderer/components/blocks/RemoteBoundary.tsx`, `apps/desktop/src/renderer/platform/atoms/persisted.ts`, `apps/desktop/src/renderer/platform/atoms/rpc-command.ts`
- `apps/desktop/src/renderer/features/workspace/pull-requests/{pull-request-atoms,pull-request-refresh-atoms,use-pull-requests}.ts`, `apps/desktop/src/renderer/features/workspace/right-panel/checkout-refresh-atoms.ts`
- `apps/desktop/src/renderer/platform/atoms/rpc-query.ts`, `apps/desktop/src/renderer/platform/hooks/use-remote-query.ts`, `apps/desktop/src/renderer/platform/atoms/{scope,palette,search}-atoms.ts`, `apps/desktop/src/renderer/platform/subscribe.ts`
- `apps/desktop/src/renderer/features/workspace/hooks.ts`, `connections/{connection-atoms,connection-hooks}.ts`, `delegation/delegation-atoms.ts`, `model-picker/inspection-family.ts`, `apps/desktop/src/renderer/features/settings/capability-atoms.ts`, `apps/desktop/src/renderer/features/compare/compare-atoms.ts`, `apps/desktop/src/renderer/features/models/use-pricing-store.ts`
- `eslint.config.mjs` (`.tsx` component block), `tests/lint-boundaries.test.ts`
- `node_modules/effect/src/reactivity/{Atom,AsyncResult,AtomRpc,Reactivity}.ts`, `node_modules/@effect/atom-react/src/Hooks.ts`
- Siblings: SKILL.md, effects.md, state-and-purity.md, react-19.md, lint.md
