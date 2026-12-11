# Renderer architecture: scope-keyed SWR data stores, a shared refresh tick, central IPC wiring, and a composition-root shell

Status: superseded by [ADR 0036](0036-effect-renderer-composition.md). The paths below name the layout at the time of the decision; see "Current layout" at the end.

The renderer is built from three cooperating layers, all store-driven:

- **Scope-keyed data slices with stale-while-revalidate** (`src/renderer/src/app/stores/data-store.ts`). Each feature store wraps one fetch in a `ScopedDataSlice<T>` keyed by `JSON.stringify(scope)`. Refetching the **same** scope keeps the last-known payload visible and replaces it on success (a deliberate fix of the loading-flash), while switching scope clears to a fresh load; out-of-order responses are dropped via a keyed guard instead of an effect-tied `cancelled` flag.
- **A shared refresh tick** (`scan-store.ts`). Data stores register a `reload` on a module-level listener set; `applyChange()` (fired by `store:changed` or `config:changed`) notifies every listener, so every mounted section refetches after a scan without polling. Lazy stores (e.g. Optimize's Yield slice, the pricing panel) only start listening once first loaded, so an unopened panel never fetches.
- **Central IPC wiring** (`subscribe.ts`). All six `window.api.on*` subscriptions live in one module that feeds store actions — never component state — and returns a teardown. `subscribe.ts` and `lib/api.ts` are the only modules that touch `window`; stores stay pure and testable.

**The shell is a composition root** (`AppShell.tsx`): it only decides splash-vs-app and mounts onboarding. Theme, hotkeys, and bootstrap logic live in hooks (`use-theme-effect`, `use-app-hotkeys`, `use-app-bootstrap`); the JSX lives in `ShellLayout` composed of store-driven components (AppSidebar, TopBar, Splash, ContentRegion) that each read their own store and the shared scope selector — no props threaded. Settings is full-bleed with its own rail, handled by `ShellLayout`.

**Why:** eight sections all read period/provider-scoped data and all must refresh on the same scan event. Centralizing the refresh trigger, the IPC wiring, and the scope model makes a section a one-liner (`createScopedDataStore(fetchX)`) and keeps every component a pure reader of its store — which is what makes the renderer testable without jsdom and keeps `window` confined to two modules.

**Amendment (background orb, several windows):** the IPC wiring is now one layer of _wiring modules_, one per window, composed from a shared one, instead of a single module.

- `app/stores/shared-wiring.ts` holds what every window needs:
  - the scan lifecycle
  - the data plane: `store:changed` / `config:changed` driving the shared refresh tick, plus FX updates
  - settings sync across windows, via the `storage` event
- `app/stores/subscribe.ts` (the app window) adds Coach events and the orb's `app:navigate`.
- `orb/beacon-wiring.ts` (the 64px orb) mounts the scan lifecycle, its placement and settings sync (for the theme): no ledger data.
- `orb/panel-wiring.ts` (the spend panel) mounts the full data plane, settings sync and its placement. Opening, folding and the first-close peek (its note and timer) belong to the main process; the panel only mirrors the placement it broadcasts.

The rule is unchanged: wiring modules and `lib/api.ts` are the only code that touches `window`, and every subscription feeds a store action, never component state. The split exists so that each window's bundle loads only the stores it uses. A single module statically importing every store made the orb load the Coach store and the app load the orb store.

**Current layout (after ADR 0036):** the Zustand stores and the `src/renderer/src/app/stores/` folder are gone; the renderer root is `src/renderer/`.

- `data-store.ts` (scoped SWR slices) → query atoms and `RpcQuerySlot`s: `platform/atoms/rpc-query.ts` and `platform/atoms/query-slot.ts`, read through `useRemote` (`platform/hooks/use-remote-query.ts`) as a `Remote<V>` (`platform/lib/remote.ts`).
- `scan-store.ts` (shared refresh tick) → `platform/atoms/scan-atoms.ts` and `platform/atoms/config-change-atoms.ts`; reads refresh by reactivity key rather than a listener set.
- `app/stores/shared-wiring.ts` and `app/stores/subscribe.ts` → per-window lifecycle handlers (`app/lifecycle-handlers.ts`, each feature's `*-lifecycle.ts`) and `platform/subscribe.ts` (shell navigation events); the orb windows keep `orb/beacon-wiring.ts` and `orb/panel-wiring.ts`.
- `lib/api.ts` → the application RPC client, `platform/lib/application-rpc.ts` over `platform/lib/rpc-connection.ts`.
- `AppShell.tsx` / `use-theme-effect` → `app/AppRoot.tsx` and `platform/hooks/use-appearance-effect.ts`; the Atom registry is provided in `app/renderer-root.tsx`.
