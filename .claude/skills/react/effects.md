# Effects

Read this before you write, keep, or review a `useEffect`, `useLayoutEffect`, `useEffectEvent` or `useSyncExternalStore`, or a custom hook that wraps one.
Part 1 says when an Effect is the wrong tool and what to use instead. Part 2 covers writing one that holds up under StrictMode, races and remounts.
Part 3 covers `useEffectEvent` (stable in React 19.2) and how to migrate away from the latest-ref pattern. Part 4 covers custom hooks, layout Effects and external stores.
Atom-backed data (queries, commands, pinning) is in effect-atoms.md. Derived state and render purity are in state-and-purity.md.
Repo baseline: React 19.2, StrictMode on in every window (`src/renderer/main.tsx:23`), eslint-plugin-react-hooks 7.1.1 recommended preset, no React Compiler.

## 0. Decision tree

Ask *why* the code runs, not *when*.

1. Does it run because the user did something (click, submit, key, drag)? Put it in the event handler.
2. Can it be computed from props, state or hook results? Compute it during render (`useMemo` only if a measured cost is above ~1ms).
3. Should a whole subtree start fresh when an identity changes? Use `key={id}`.
4. Should one field change when a prop changes? Store less (an id, then derive). Otherwise adjust it during render behind a previous-value guard.
5. Does it read a value that changes outside React? Use the store's hook: atom data through a feature store hook, anything else through `useSyncExternalStore`.
6. Does it run once per window load? Put it in `initializeRendererWindow` / `renderer-root.tsx` or a pinned atom, not in a component Effect.
7. Does it remote-read over RPC? Use `useRemoteQuery` (see effect-atoms.md), not fetch-in-Effect.
8. Is it keeping a real external system in sync while the component is on screen (DOM API, xterm, ResizeObserver, window listener, timer, pdf.js)? Only then use `useEffect` with a cleanup, inside a purpose-named hook.

An Effect that only reads React state and sets other React state should be deleted.

---

## 1. You might not need an Effect

**Derive, do not store and sync.**
If a value can be computed from props, state or atoms, compute it in the body. A state copy kept in sync by an Effect renders once with a stale value, then renders again.
**Why:** the first paint shows the old value, every child renders twice, and the copy drifts when one writer forgets to update it.
```tsx
// BAD
const [label, setLabel] = useState('')
useEffect(() => { setLabel(`${task.title} (${task.status})`) }, [task.title, task.status])
// GOOD
const label = `${task.title} (${task.status})`
```
Lint: `react-hooks/set-state-in-effect` (warn in this repo).

**Do not copy query results into local state.**
Derive from the `QuerySnapshot` during render. Accumulate pages in an atom, or in a reducer fed by the handler that asks for the next page.
**Why:** this is most of the repo's `set-state-in-effect` warnings: one render with stale or empty data per update, plus order-dependent merges. Bad examples: `src/renderer/features/workspace/WorkspaceConversation.tsx:257-275` (transcript paging driven by `processedRequest`) and `src/renderer/features/workspace/WorkspaceProjects.tsx:116-120` (`setProjects(appendUniquePage(...))` when `projectsQuery.data` changes).
Lint: `react-hooks/set-state-in-effect`.

**Store the id, derive the object.**
Keep `selectedId` in state and compute `items.find(i => i.id === selectedId) ?? null`. Do not store the object and patch it in an Effect when the list refreshes.
**Why:** the stored object goes stale after a refresh and needs a fix-up Effect, which paints one wrong frame.
Lint: none. Check by hand.

**Reset a subtree with `key`.**
Split out the inner component and render `<Inner key={conversationId} />`. Do not write `useEffect(() => setDraft(''), [conversationId])`.
**Why:** the Effect version paints the old draft under the new conversation for one frame (and can send it there), and every stateful child added later must be reset by hand.
```tsx
export function ConversationComposer(props: Props) {
  return <ComposerForm {...props} key={props.conversationId} />
}
```
Lint: `react-hooks/set-state-in-effect`.

**Adjust part of the state during render, guarded.**
If a single field must follow a prop, compare it with a stored previous value and set the state during render, for this component only. A good repo example is `src/renderer/features/workspace/right-panel/WorkspaceRightPanel.tsx:119-121` (it adds `activeSurface` to `mountedSurfaces` during render, and the guard ends the loop).
**Why:** React re-renders immediately, before children render or the DOM commits. An Effect paints first. An unguarded set during render loops forever.
```tsx
const [prevSource, setPrevSource] = useState(source)
if (source !== prevSource) { setPrevSource(source); setPage(1) }
```
Lint: `react-hooks/set-state-in-render` (error; it accepts the conditional form).

**Clamp where you set, not afterwards.**
Enforce invariants in the updater (`setIndex(i => Math.min(i + 1, total - 1))`), the way `src/renderer/features/workspace/requests/QuestionForm.tsx:92` clamps `index`.
**Why:** `if (index > max) setIndex(max)` in render or in an Effect either loops or paints the invalid value first.
Lint: `react-hooks/set-state-in-render`.

**User-caused work belongs in the handler.**
Submit, send, archive and register run in the handler. Do not set a `submitted` flag and react to it in an Effect.
**Why:** a flag-driven Effect fires twice under StrictMode, fires again when an unrelated dependency changes, and fires on remount (a toast on every reload, a duplicate send).
```tsx
// BAD
useEffect(() => { if (submitted) void send(draft) }, [submitted, draft])
// GOOD
const handleSubmit = () => { void send(draft); setDraft(empty) }
```
Lint: none. Check by hand.

**No chains of state-setting Effects.**
Compute every next value inside the one handler (use local `const next = ...`, because state is a snapshot) and derive the rest. Effects that react to a state transition with a ref guard ("if status changed, bump refreshKey") belong in the handler, or in the atom that owns the stream.
**Why:** each link costs a full subtree render, and setting a past value (undo, restore) replays the whole chain. Bad example: `src/renderer/features/workspace/right-panel/WorkspaceRightPanel.tsx:116-118` closes the diff surface from an Effect that watches derived `staleDiff`.
Exception: a chain where each step is a real network sync (options for select B depend on a fetch keyed by select A).
Lint: none. Check by hand.

**Notify the parent from the same event.**
Call `onChange(next)` in the handler that calls `setX(next)`, or lift the state and make the child controlled.
**Why:** `useEffect(() => onChange(x), [x, onChange])` lands one render late, and it reruns whenever the parent passes a new inline callback. Bad example: `src/renderer/features/workspace/WorkspaceChatColumn.tsx:108-118` picks a fallback conversation through `onSelectConversation` from an Effect.
Exception: if the change comes from an external stream (terminal status, browser page title), there is no handler. Keep the Effect and wrap the callback in `useEffectEvent` (Part 3). `src/renderer/features/workspace/terminal/TerminalPane.tsx:250-252` and `src/renderer/features/workspace/browser-preview/WorkspaceBrowserPreview.tsx:100-102` are cases of this.
Lint: none. Check by hand.

**Data flows down.**
Never pass fetched data up with `useEffect(() => onLoaded(data), [data])`. The shared parent or a store hook owns the read, and children receive it.
**Why:** child-to-parent writes from Effects make data flow untraceable and add one render of lag.
Lint: none. Check by hand.

**One-time init lives at the window root.**
Storage hydration, bootstrap and main-process subscriptions run in `initializeRendererWindow` / `src/renderer/app/renderer-root.tsx` or in a pinned atom. They do not run in `useEffect(..., [])` inside a component.
**Why:** `[]` Effects run twice in dev and again on every remount (route change, `key`, `<Activity>`). Do not copy `src/renderer/features/workspace/use-workspace-navigation.ts:26-28` (it hydrates from `localStorage` in the Effect of every caller of the hook).
Lint: none. Check by hand.

**Lazy initial state uses the initializer.**
`useState(() => readDraft(request))`, not an Effect that sets the state after mount.
**Why:** the Effect version renders the wrong default first and flashes.
Lint: `react-hooks/set-state-in-effect`.

**Prefer CSS or attributes for visuals.**
Fade-ins and pulses are CSS animations. Use `autoFocus` when focusing on mount is all you need.
**Why:** less code and no cleanup bugs. A `requestAnimationFrame` loop in an Effect leaks when the cleanup is wrong.
Lint: none.

---

## 2. Writing a correct Effect

**Think in start/stop pairs, not lifecycles.**
Setup says how to start syncing with the *current* props. Cleanup says how to stop. React runs the pair whenever dependencies change, on StrictMode remount, on Fast Refresh, and when `<Activity>` hides the subtree.
**Why:** code written as "on mount" never resubscribes when `terminalId` changes, and it breaks inside a hidden Activity.
Lint: `react-hooks/exhaustive-deps`.

**Cleanup mirrors setup.**
Pair `addEventListener`/`removeEventListener`, `setInterval`/`clearInterval`, `observe`/`disconnect`, `new Terminal`/`dispose`, `showModal`/`close`. Idempotent setters need no cleanup. Good examples: `src/renderer/features/workspace/right-panel/file-previews/PdfPreview.tsx:80-85` (ResizeObserver), `src/renderer/features/workspace/terminal/TerminalPane.tsx:116-248` (xterm plus observers disposed together), `src/renderer/stores/hooks/use-theme-effect.ts:10-22` (matchMedia listener).
**Why:** a missing cleanup gives two intervals ticking after a remount, duplicate key handlers, and leaked IPC subscriptions on every navigation.
```tsx
useEffect(() => {
  const host = hostRef.current
  if (!host) return
  const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 640))
  observer.observe(host)
  return () => observer.disconnect()
}, [])
```
Lint: none in this repo (`@eslint-react/web-api-no-leaked-*` would catch it). Check by hand.

**Use a block body.**
An Effect's return value is its cleanup. `useEffect(() => el.scrollTo(0, 0))` is fine only while the call returns `undefined`. A concise body that returns a promise or a value breaks the cleanup. Returning the cleanup on purpose (`useEffect(() => clearAdvance, [])`, `QuestionForm.tsx:84`) is the only accepted concise form.
**Why:** React calls whatever you return on teardown, and a non-function value is a runtime error.
Lint: none. Check by hand.

**StrictMode: fix the Effect, never guard it.**
In dev, React runs setup, then cleanup, then setup on mount. Ask "does it work after a remount?", not "how do I run it once?". The user must not be able to tell setup-cleanup-setup apart from a single setup.
**Why:** the double run exposes the missing cleanup or race that would otherwise show up on navigate-away-and-back. A `useRef` "already ran" guard hides the dev symptom but still leaks on a real unmount and remount.
```tsx
// BAD
const started = useRef(false)
useEffect(() => { if (started.current) return; started.current = true; session.attach() }, [session])
// GOOD
useEffect(() => { const detach = session.attach(); return detach }, [session])
```
A ref guard is never acceptable for acquiring a resource (connection, subscription, timer). Leave fire-and-forget analytics unguarded.
Lint: none. Check by hand.

**Async work: ignore or abort stale results in cleanup.**
Every Effect that awaits must make sure a superseded run cannot set state. Use `AbortController` when the work is cancellable, and check `signal.aborted` (or a per-run `let active = true`) before each `setState`, including after chained awaits. The Effect callback cannot itself be `async`.
**Why:** responses arrive out of order. Switching file A to file B can paint A last. Good example: `src/renderer/features/workspace/right-panel/file-previews/PdfPreview.tsx:44-78` aborts the read, checks `aborted` after both awaits, and destroys the pdf.js task in cleanup.
```tsx
useEffect(() => {
  const controller = new AbortController()
  readPreviewFile(source, controller.signal).then(
    bytes => { if (!controller.signal.aborted) setBytes(bytes) },
    cause => { if (!controller.signal.aborted) setError(messageOf(cause)) },
  )
  return () => controller.abort()
}, [source])
```
For RPC reads, do not write this at all: use `useRemoteQuery`, which already drops superseded responses (effect-atoms.md).
Lint: none. Check by hand.

**No `mounted.current` flags.**
A component-wide "is mounted" ref is not request-scoped. A request for the old `source` that resolves while the component is still mounted still lands.
**Why:** it hides missing cancellation. Bad examples: `src/renderer/features/workspace/devices/use-workspace-devices.ts:56-76` and `src/renderer/features/workspace/right-panel/diff-review-queries.ts:75-81`.
Lint: none. Check by hand.

**Do not set state synchronously at the top of an Effect.**
`setLoading(true)` or `setNow(Date.now())` as the first statement of an Effect forces an extra render. Seed the value in the `useState` initializer, derive "loading" from the request identity, or set it in the handler that starts the work. Bad example: `src/renderer/features/workspace/timeline/use-elapsed.ts:10`.
**Why:** a cascading render, and the first paint shows the value from before the Effect.
Lint: `react-hooks/set-state-in-effect`. Calls inside subscription callbacks and after `await` are not reported.

**Dependencies are not chosen; change the code to shrink them.**
List every reactive value the Effect reads. Never lie to the array and never add a bare `eslint-disable`. To make the Effect run less often:
- depend on primitives (`task.id`, not `task`)
- compute the boolean outside (`const narrow = width < 768`) and depend on that
- use updater functions (`setCount(c => c + 1)`) to drop the state dependency
- move objects and functions that are only used by the Effect inside it, or to module scope
- move non-reactive reads into `useEffectEvent` (Part 3)
- if a dependency comes from a function rebuilt every render (`src/renderer/features/workspace/terminal/use-terminal-tabs.ts:53` feeding the Effect at `:91`), stabilise it at the source
**Why:** a missing dependency is a stale closure. An object dependency reruns the Effect every render (reconnect loops).
```tsx
// BAD: reruns on every parent render because options is a new object
useEffect(() => { const c = connect(options); return () => c.close() }, [options])
// GOOD
const { host, port } = options
useEffect(() => { const c = connect({ host, port }); return () => c.close() }, [host, port])
```
Lint: `react-hooks/exhaustive-deps` (warn here; treat it as an error).

**Read `ref.current` into a local before the cleanup.**
A cleanup that reads `someRef.current` sees the value at teardown, not the one setup used.
**Why:** the cleanup tears down the wrong node or instance. Currently flagged at `src/renderer/features/workspace/right-panel/file-previews/PdfPreview.tsx:75`.
Lint: `react-hooks/exhaustive-deps`.

**One Effect per synchronization process.**
Split Effects whose setups have unrelated dependencies (a connection keyed by `roomId`, a log keyed by `route`). Do not merge them because they happen to run at the same time.
**Why:** a merged Effect tears down the connection whenever the logging dependency changes.
Lint: none. Check by hand.

---

## 3. `useEffectEvent` (stable in React 19.2)

**Use it for non-reactive reads inside an Effect.**
When an Effect must call the latest callback or read the latest props without resubscribing, wrap that logic: `const onKey = useEffectEvent((id: string) => choose(question, id, false))`. Good example: `src/renderer/features/workspace/requests/QuestionForm.tsx:113-129` (the keydown listener resubscribes only on `disabled`/`options` and still reads the current `question`).
**Why:** without it, a parent's new inline callback reconnects the listener or socket on every render, or an interval keeps resetting and never fires.
Lint: `react-hooks/exhaustive-deps` knows Effect Events and does not ask for them as deps.

**Call it only from Effects and from callbacks those Effects register.**
Do not call it during render, from JSX handlers, or pass it to children or other hooks. Declare it right next to the Effect that uses it. A custom hook may wrap a callback it *receives* (`useInterval(callback)` doing `const tick = useEffectEvent(callback)`). It must not receive an Effect Event from its caller.
**Why:** React throws "A function wrapped in useEffectEvent can't be called during rendering", and a handler call can read a value that has not been committed yet.
Lint: `react-hooks/rules-of-hooks` ("can only be called from Effects and Effect Events").

**Never list it in the dependency array.**
Its identity changes on every render on purpose.
**Why:** listing it reruns the Effect on every render.
Lint: `react-hooks/exhaustive-deps` ("must not be included in the dependency array").

**Do not use it to silence the linter.**
Wrap only logic that is a reaction to an event (log, notify, read the theme). A value whose change should resync the Effect stays a dependency.
**Why:** wrapping `roomId` inside an Effect Event means a room change never reconnects.
Lint: none. Check by hand.

**Migrate latest-ref Effects.**
The pattern `const cb = useRef(fn); useEffect(() => { cb.current = fn })` exists only to get "latest fn without a dependency". If every call site of the ref is inside an Effect or a subscription that Effect created, replace it.
**Why:** the ref is written after commit, so anything that runs earlier in the same commit (a layout Effect, an earlier passive Effect) sees the previous function. It is also boilerplate.
```tsx
// BAD (WorkspaceBrowserPreview.tsx:94-102)
useEffect(() => { callbacks.current = { onTitleChange, onNewTab, onShortcut } })
useEffect(() => { callbacks.current.onTitleChange?.(state?.title || url || 'Browser') }, [state?.title, url])
// GOOD
const reportTitle = useEffectEvent((title: string) => onTitleChange?.(title))
const title = state?.title || url || 'Browser'
useEffect(() => { reportTitle(title) }, [title])
```
Candidates: `src/renderer/features/workspace/browser-preview/WorkspaceBrowserPreview.tsx:94-96` (`callbacks`), `:110-112` (`focusAppRef`), and `src/renderer/features/workspace/terminal/TerminalPane.tsx:99-102` (`linkRef`, read in xterm's link handler, which is a subscription registered by the Effect).
Keep the ref when the latest value is also called from event handlers or from async work started outside an Effect. Example: `src/renderer/features/workspace/devices/use-workspace-devices.ts:53-59` (`commands.current` is used by `refresh`, which handlers call too). There, write the ref in `useLayoutEffect` so it is current before passive Effects run.
Lint: none enforces it. Check by hand.

---

## 4. Custom hooks, layout Effects, external stores

**Hide every raw Effect behind a purpose-named hook.**
Components should say what they want (`useElapsedMs(since, active)`, `useQueuedTerminalCommands(owner)`), not how. Name hooks after the use case: `useOnlineStatus`, `useTerminalSession`, `useDocumentPreview`. Only functions that call hooks get the `use` prefix.
**Why:** data flow becomes explicit (args in, value out), callers cannot add unrelated deps, and swapping to a better primitive later (`useSyncExternalStore`, an atom) touches one file.
Lint: `react-hooks/rules-of-hooks` (only components and `use*` functions may call hooks).

**No lifecycle wrappers.**
Never write or import `useMount`, `useEffectOnce`, `useUpdateEffect`, `useDidUpdate`, `useUnmount`.
**Why:** `exhaustive-deps` checks only direct `useEffect` calls, so `useMount(() => attach(terminalId))` hides the missing dependency and never reattaches. "Once" is also false under StrictMode and `<Activity>`.
Lint: none (`additionalEffectHooks` is not configured). Check by hand.

**Hooks share logic, not state.**
Each call has its own state and Effects. Shared state goes in an atom behind a store hook, or in a lifted parent.
**Why:** two components calling `useWorkspaceNavigation` each run its hydration Effect. If you meant one copy, put it in the store.
Lint: none. Check by hand.

**When Effects coordinate, move the logic out of React.**
If several Effects have to sequence one protocol, put it in a plain module or an Effect service or atom. The React Effect then only starts and stops it.
**Why:** cross-Effect coordination through refs and flags is where ordering bugs live.
Lint: none. Check by hand.

**Default to `useEffect`. Use `useLayoutEffect` only to measure or pin before paint.**
Use the layout variant when the user would see a flicker otherwise: measure and reposition, keep a scroll anchor, pin to bottom. Good example: `src/renderer/features/workspace/timeline/ToolOutputPanel.tsx:36-40` keeps the running tool output scrolled to the end.
**Why:** layout Effects block paint, and a `setState` inside one flushes every pending Effect synchronously. Overuse makes typing and scrolling janky.
Lint: `react-hooks/set-state-in-effect` accepts `setState` from a ref measurement in `useLayoutEffect`.

**Never use `useInsertionEffect` in app code.**
It is for CSS-in-JS libraries.
**Why:** it cannot update state and refs are not attached when it runs.
Lint: none.

**Read external mutable sources with `useSyncExternalStore`.**
For matchMedia, `navigator.onLine`, or a module-level store outside Atom, use `useSyncExternalStore(subscribe, getSnapshot)` in a named hook. Do not mirror the value into `useState` from an Effect. Good example: `src/renderer/features/workspace/terminal/terminal-command-queue.ts:28-37` (module-scope `subscribe`, cached snapshot with a shared `EMPTY`). Bad example: `src/renderer/shared/hooks/use-mobile.ts:5-18` (matchMedia + `setIsMobile` in an Effect, starts `undefined`).
**Why:** the Effect version renders a guessed default first, can tear under concurrent rendering, and trips `set-state-in-effect`.
```ts
const query = window.matchMedia('(max-width: 767px)')
const subscribe = (cb: () => void) => {
  query.addEventListener('change', cb)
  return () => query.removeEventListener('change', cb)
}
export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribe, () => query.matches)
}
```
Lint: `react-hooks/set-state-in-effect` catches the Effect version.

**Keep `getSnapshot` cached and `subscribe` stable.**
`getSnapshot` must return the same value (by `Object.is`) until the store changes. Define `subscribe` at module scope, or with `useCallback` keyed on its argument.
**Why:** a fresh object from `getSnapshot` causes an infinite render loop. A new `subscribe` every render unsubscribes and resubscribes on every render. `src/renderer/features/workspace/right-panel/use-code-worker-status.ts:8-12` passes an inline `subscribe` lambda, so it resubscribes to the pool on every render. Fix it with `useCallback(..., [pool])`.
Lint: none. Check by hand.

**Never hand-roll `useSyncExternalStore` over atoms.**
Atom data is already an external store with a React binding (`useAtomValue` inside a `.ts` store hook). Components consume the store hook and never mirror atom values into local state. Do not suspend (`use`, `lazy`) on store values: store updates cannot be Transitions.
**Why:** a second copy lags one render and races invalidation on `store:changed`.
Lint: `no-restricted-syntax` / `import-x/no-restricted-paths` stop `.tsx` files importing `@effect/atom-react` or atoms (see effect-atoms.md).

---

## Sources

- https://react.dev/learn/you-might-not-need-an-effect
- https://react.dev/learn/synchronizing-with-effects
- https://react.dev/learn/lifecycle-of-reactive-effects
- https://react.dev/learn/separating-events-from-effects
- https://react.dev/learn/removing-effect-dependencies
- https://react.dev/learn/reusing-logic-with-custom-hooks
- https://react.dev/reference/react/useEffect
- https://react.dev/reference/react/useEffectEvent
- https://react.dev/reference/react/useLayoutEffect
- https://react.dev/reference/react/useSyncExternalStore
- https://react.dev/reference/eslint-plugin-react-hooks/lints/set-state-in-effect
- https://react.dev/reference/eslint-plugin-react-hooks/lints/exhaustive-deps
- https://react.dev/blog/2025/10/01/react-19-2
- https://overreacted.io/a-complete-guide-to-useeffect/
- `eslint.config.mjs` (renderer block; `set-state-in-effect` downgraded to warn)
- `docs/adr/0036-effect-renderer-composition.md`, `docs/adr/0014-tanstack-router-navigation.md` (no route loaders), `docs/development.md:41-60`
- Repo examples cited above under `src/renderer/`
- Siblings: SKILL.md, state-and-purity.md, effect-atoms.md, react-19.md, lint.md
