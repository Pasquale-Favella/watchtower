# Renderer: invariants

React 19.2 with the React Compiler, Effect atoms as the data layer (ADR 0036), shadcn on base-ui primitives. Read
`.claude/skills/react/SKILL.md` before writing a component or hook; `effect-atoms.md` there has the patterns.

## Atoms behind hooks, plain data in components

- A `.tsx` file never imports `@effect/atom-react`, `effect/reactivity/*`, atoms, the registry or RPC clients. Atoms live
  in `atoms.ts` / `*-atoms.ts`; hooks that read them live in `.ts` modules (`use-*.ts`, `*-hooks.ts`, `hooks.ts`).
  Lint and `tests/lint-boundaries.test.ts` enforce it.
- No `useEffect` in `.tsx` (`watchtower-effect/no-effect-in-component`) and never an Effect to load data: remote
  reads are query atoms or `RpcQuerySlot`s, events are Stream atoms, commands are `runtime.fn` atoms. The few
  legitimate Effects (pinning, imperative widgets, observers) live in named hooks.
- Cross-feature imports go through the feature's `public.ts` (data, hooks) or `public-ui.ts` (components), enforced as a lint error. Never export a component from `public.ts`: a hook importer would pull the whole UI (and its workers) along.

## Remote state

- A read reaches a component as `Remote<V>` (`platform/lib/remote.ts`): `Loading | Ready{data, refreshing, staleError}
| Failed{error}`, built with `remoteOf` / `useRemote`. Render it with `<RemoteBoundary>` or a match on `_tag`; never
  parallel `loading`/`error`/`data` fields. Content that renders without the data shows the read's error with `<RemoteNotice>`; a nullable payload goes through `remoteNonNull`. Text reads of a `Remote` go through `remoteData` / `remoteErrorMessage`; a command atom's error message is `resultErrorMessage(result)`.
- Errors shown to the user are fixed messages; a dropped connection reads as "Reconnecting", not as the RPC error.
- Commands: `pending` comes from the atom's `waiting` (`useWorkspaceCommand`) or an `isolatedCommand` in-flight count;
  no `useState(pending)` + lock ref + `try/finally` in new code.

## Invalidation by reactivity key

- Reads declare reactivity keys; writers call `Reactivity.invalidate(keys)` or wrap the command in
  `Reactivity.mutation` inside the window runtime (`checkout-refresh-atoms.ts`, `pull-request-refresh-atoms.ts`).
  No revision counters in React state, no `refreshKey` props, no `window` CustomEvents.
- Attach keys with the window runtime (`runtime.withReactivity`, `ApplicationClient.runtime.factory.withReactivity`),
  never the global `Atom.withReactivity`/`Atom.runtime`: they use another Reactivity instance.
- Polling only where the source cannot notify (forge pull requests), as a Stream atom mounted while visible.
- localStorage preferences are `persistedAtom(key, schema, initial)` (`platform/atoms/persisted.ts`), never hydrated
  from an Effect.

## Composition

- Large widgets are compounds (`Composer.*`, `RightPanel.*`, `ConversationDetails`, `RequestCard`, `ChatHeader`):
  parts share state through a context, variations are composition rather than boolean props, and each part's root
  element carries `data-slot="<component>-<part>"` for styling and tests.
- A right-panel surface is one `RightPanelSurfaceDefinition` built by a `use*Surface` hook next to its feature and
  listed by the panel host; visited surfaces stay mounted and receive `visible`.
- Multi-step UI state is a pure `*-machine.ts` (`transition(state, event) → {state, effects}`) with a thin atom driver.
- Use the primitives in `components/ui` (base-ui) before writing a new one; no raw `createPortal`.

## Window title bar

- The main window has no native frame: the system's window controls float over the top row (`main.css`, "window title
  bar"). A header at the top edge uses `titlebar-row`, which sets its height, drags the window and stays clear of the
  controls; an interactive element in it that the utility does not know needs `[-webkit-app-region:no-drag]`.
- A new popup primitive goes in the no-drag list there and passes `usePopupCollisionPadding()` to its positioner.

## Verification

- React Compiler coverage baseline (`tests/react-compiler-coverage.test.ts`): no new skipped functions.
- Lint errors are bug reports: never disable a `react-hooks` or boundary rule.
