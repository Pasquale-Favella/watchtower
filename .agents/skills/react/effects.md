# Effects

Read this before you write, keep, or review a `useEffect`, `useLayoutEffect`, `useEffectEvent` or `useSyncExternalStore`, or a custom hook that wraps one.
Part 1 says when an Effect is the wrong tool and what to use instead. Part 2 covers writing one that holds up under StrictMode, races and remounts.
Part 3 covers `useEffectEvent` (stable in React 19.2) and how to migrate away from the latest-ref pattern. Part 4 covers custom hooks, layout Effects and external stores.
Atom-backed data (queries, commands, pinning) is in effect-atoms.md. Derived state and render purity are in state-and-purity.md.
Repo baseline: React 19.2, StrictMode on in every window (`apps/desktop/src/renderer/main.tsx`), eslint-plugin-react-hooks 7.1.1 `recommended-latest` at error, zero lint baseline (lint.md), no React Compiler. Effects never appear in `.tsx` (`watchtower-effect/no-effect-in-component`) and never contain `async` or `.then` (`no-async-effect`): they live in named `use-*.ts` hooks.

## 0. Decision tree

Ask *why* the code runs, not *when*.

1. Does it run because the user did something (click, submit, key, drag)? Put it in the event handler.
2. Can it be computed from props, state or hook results? Compute it during render (`useMemo` only if a measured cost is above ~1ms).
3. Should a whole subtree start fresh when an identity changes? Use `key={id}`.
4. Should one field change when a prop changes? Store less (an id, then derive). Otherwise adjust it during render behind a previous-value guard.
5. Does it read a value that changes outside React? Use the store's hook: atom data through a feature store hook, anything else through `useSyncExternalStore`.
6. Does it run once per window load? Put it in `initializeRendererWindow` / `renderer-root.tsx` or a pinned atom, not in a component Effect.
7. Does it remote-read over RPC? Use a query atom or slot read through a feature hook (`useRemote`, see effect-atoms.md), not fetch-in-Effect.
8. Is it focusing, scrolling, measuring or observing a DOM node this component renders? Use a callback ref (Part 1, "Focus, scroll, measure, observe").
9. Is it keeping a real external system in sync while the component is on screen (xterm, window listener, timer, pdf.js, a third-party widget)? Only then use `useEffect` with a cleanup, inside a purpose-named hook.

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
Lint: `react-hooks/set-state-in-effect` (error), `react-you-might-not-need-an-effect/no-derived-state`.

**Do not copy query results into local state.**
Derive from the hook's `Remote<V>` during render. Accumulate pages in an atom, or in a reducer fed by the handler that asks for the next page.
**Why:** one render with stale or empty data per update, plus order-dependent merges.
```tsx
// BAD
const query = useProjects(request)
const [projects, setProjects] = useState<Project[]>([])
useEffect(() => { if (query.data) setProjects(prev => appendUniquePage(prev, query.data)) }, [query.data])
```
GOOD is an atom that owns the accumulation: the transcript's pages live in `conversationTranscriptAtom` (`features/workspace/workspace-atoms.ts`, pure state in `conversation-transcript.ts`), a driver atom runs the reads while mounted, and the component only asks for the next older page.
Lint: `react-hooks/set-state-in-effect`, `react-you-might-not-need-an-effect/no-derived-state`.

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
If a single field must follow a prop, compare it with a stored previous value and set the state during render, for this component only. A good repo example is `RightPanel.Root` in `apps/desktop/src/renderer/features/workspace/right-panel/RightPanel.tsx` (it adds the active surface to its `mounted` set during render, and the `has` guard ends the loop).
**Why:** React re-renders immediately, before children render or the DOM commits. An Effect paints first. An unguarded set during render loops forever.
```tsx
const [prevSource, setPrevSource] = useState(source)
if (source !== prevSource) { setPrevSource(source); setPage(1) }
```
Lint: `react-hooks/set-state-in-render` (error; it accepts the conditional form).

**Clamp where you set, not afterwards.**
Enforce invariants in the updater (`setIndex(i => Math.min(i + 1, total - 1))`), the way `goTo` in `apps/desktop/src/renderer/features/workspace/requests/QuestionForm.tsx` clamps `index` inside the updater.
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
**Why:** each link costs a full subtree render, and setting a past value (undo, restore) replays the whole chain. Bad example: closing a panel surface from an Effect that watches a derived `staleDiff` flag; close it where the flag is computed, in the handler or the atom.
Exception: a chain where each step is a real network sync (options for select B depend on a fetch keyed by select A).
Lint: none. Check by hand.

**Notify the parent from the same event.**
Call `onChange(next)` in the handler that calls `setX(next)`, or lift the state and make the child controlled.
**Why:** `useEffect(() => onChange(x), [x, onChange])` lands one render late, and it reruns whenever the parent passes a new inline callback. Bad example: picking a fallback conversation by calling `onSelectConversation` from an Effect; derive the fallback or pick it in the handler.
Exception: if the change comes from an external stream (terminal status, browser page title), there is no handler. Keep the Effect and wrap the callback in `useEffectEvent` (Part 3). `useReportedBrowserTitle` in `apps/desktop/src/renderer/features/workspace/browser-preview/use-browser-preview-sync.ts` and `useReportedDeviceTitle` in `devices/use-device-panel-sync.ts` are cases of this.
Lint: `react-you-might-not-need-an-effect/no-pass-live-state-to-parent` and `no-pass-data-to-parent` catch the plain shapes; the external-stream exception is a one-line disable with a reason if the rule misfires.

**Data flows down.**
Never pass fetched data up with `useEffect(() => onLoaded(data), [data])`. The shared parent or a store hook owns the read, and children receive it.
**Why:** child-to-parent writes from Effects make data flow untraceable and add one render of lag.
Lint: none. Check by hand.

**One-time init lives at the window root.**
Storage hydration, bootstrap and main-process subscriptions run in `initializeRendererWindow` / `apps/desktop/src/renderer/app/renderer-root.tsx` or in a pinned atom. They do not run in `useEffect(..., [])` inside a component.
**Why:** `[]` Effects run twice in dev and again on every remount (route change, `key`, `<Activity>`). Do not copy a hook that hydrates from `localStorage` in the Effect of every caller (`useWorkspaceNavigation` in `features/workspace/navigation/use-workspace-navigation.ts` still does).
Lint: none. Check by hand.

**Lazy initial state uses the initializer.**
`useState(() => readDraft(request))`, not an Effect that sets the state after mount.
**Why:** the Effect version renders the wrong default first and flashes.
Lint: `react-hooks/set-state-in-effect`.

**Prefer CSS or attributes for visuals.**
Fade-ins and pulses are CSS animations. Use `autoFocus` when focusing on mount is all you need.
**Why:** less code and no cleanup bugs. A `requestAnimationFrame` loop in an Effect leaks when the cleanup is wrong.
Lint: none.

**Focus, scroll, measure, observe: use a callback ref, not an Effect.**
Work on a DOM node the component renders runs from `ref={fn}`, not from `useEffect` + a ref object. React 19 calls the callback when the node attaches (commit, DOM exists, before paint) and, if it returns a function, calls that on detach; a callback that returns nothing is called with `null` on detach. No dependency array, no `ref.current` read, no lag of one render.
**Why:** the Effect version needs a ref object, a deps array that guesses when the node appears, and (for observers) a cleanup you can forget. A conditional `ref={cond ? fn : undefined}` runs the work exactly when `cond` becomes true. `no-effect-in-component` bans the Effect in `.tsx` anyway.
```tsx
// BAD: ref object + effect to reach a node the render just committed
const row = useRef<HTMLLIElement>(null)
useEffect(() => { if (active) row.current?.scrollIntoView({ block: 'nearest' }) }, [active])
// GOOD: module-level callback ref, attached only while active
function scrollIntoNearestView(node: HTMLElement | null): void { node?.scrollIntoView({ block: 'nearest' }) }
<li ref={active ? scrollIntoNearestView : undefined} />

// observer with cleanup: the returned function is the cleanup
const observeWidth = useCallback((node: HTMLElement) => {
  const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0))
  observer.observe(node)
  return () => observer.disconnect()
}, [])
<div ref={observeWidth} />
```
Rules: define the callback at module scope or with `useCallback`; an inline arrow has a new identity every render and is detached and re-attached each time. Use a block body (a concise body that returns a value is a type error in React 19, as it would be read as a cleanup). StrictMode attaches, detaches and re-attaches in dev, so the cleanup must mirror the setup. `setState` inside the callback is allowed (it re-renders synchronously after commit); keep it to measurements. Collections of nodes: `ref={el => { if (el) nodes.set(id, el); else nodes.delete(id) }}` into a ref'd `Map`. Repo examples: `revealSelection` / `focusSelectedRow` in `features/settings/harness-pane.tsx` and `scrollIntoNearestView` in `features/workspace/WorkspacePromptInput.tsx` (module-level, attached conditionally).
Keep an Effect when the node outlives the callback's reasons to run: a widget that reacts to props over time (xterm, pdf.js), or a window/document listener (no node).
Lint: none enforces the choice; `react-hooks/refs` and `@eslint-react/web-api-no-leaked-resize-observer` check the result.

---

## 2. Writing a correct Effect

**Think in start/stop pairs, not lifecycles.**
Setup says how to start syncing with the *current* props. Cleanup says how to stop. React runs the pair whenever dependencies change, on StrictMode remount, on Fast Refresh, and when `<Activity>` hides the subtree.
**Why:** code written as "on mount" never resubscribes when `terminalId` changes, and it breaks inside a hidden Activity.
Lint: `react-hooks/exhaustive-deps`.

**Cleanup mirrors setup.**
Pair `addEventListener`/`removeEventListener`, `setInterval`/`clearInterval`, `observe`/`disconnect`, `new Terminal`/`dispose`, `showModal`/`close`. Idempotent setters need no cleanup. Good examples: `usePdfViewportWidth` in `apps/desktop/src/renderer/features/workspace/right-panel/file-previews/use-pdf-preview.ts` (ResizeObserver), `apps/desktop/src/renderer/features/workspace/terminal/use-terminal-pane.ts` (xterm plus observers disposed together), `apps/desktop/src/renderer/platform/hooks/use-media-query.ts` (matchMedia listener).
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
Lint: `@eslint-react/web-api-no-leaked-{event-listener,interval,timeout,resize-observer}` (error). Other observers, `requestAnimationFrame` and IPC subscriptions: check by hand.

**Use a block body.**
An Effect's return value is its cleanup. `useEffect(() => el.scrollTo(0, 0))` is fine only while the call returns `undefined`. A concise body that returns a promise or a value breaks the cleanup. Returning the cleanup on purpose (`useEffect(() => cancel, [cancel])` in `useQuestionAutoAdvance`, `requests/question-form-hooks.ts`) is the only accepted concise form.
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
Every Effect that starts async work must make sure a superseded run cannot set state. Use `AbortController` when the work is cancellable, and check `signal.aborted` (or a per-run `let active = true`) before each `setState`, including after chained awaits. The Effect callback cannot be `async` and, under `watchtower-effect/no-async-effect`, cannot contain `async` functions or `.then` either: put the awaits in a module-level function that starts the work and returns its cancel function, and let the Effect call it.
**Why:** responses arrive out of order. Switching file A to file B can paint A last. Good example: `usePdfDocument` in `apps/desktop/src/renderer/features/workspace/right-panel/file-previews/use-pdf-preview.ts` hands an `AbortSignal` to `loadPdfDocument`, which checks `aborted` after its awaits and returns the destroy function the Effect's cleanup calls.
```tsx
// module level: owns the awaits, returns how to stop
function loadBytes(source: string, onBytes: (bytes: Uint8Array) => void, onError: (message: string) => void): () => void {
  const controller = new AbortController()
  void readPreviewFile(source, controller.signal).then(
    bytes => { if (!controller.signal.aborted) onBytes(bytes) },
    cause => { if (!controller.signal.aborted) onError(messageOf(cause)) },
  )
  return () => controller.abort()
}
// hook: Effect Events keep the callbacks out of the deps
const opened = useEffectEvent(setBytes)
const failed = useEffectEvent(setError)
useEffect(() => loadBytes(source, bytes => opened(bytes), message => failed(message)), [source])
```
For RPC reads, do not write this at all: read a query slot with `useRemote`, which already drops superseded responses (effect-atoms.md).
Lint: `watchtower-effect/no-async-effect` (error) forbids the inline form. Stale-result checks: by hand.

**No `mounted.current` flags.**
A component-wide "is mounted" ref is not request-scoped. A request for the old `source` that resolves while the component is still mounted still lands.
**Why:** it hides missing cancellation. A hook that sets `mounted.current = true` in an Effect and tests it after each await is the shape to remove (a few still exist in the devices and diff-review hooks): scope the check to the run with the abort/`active` pattern above.
Lint: none. Check by hand.

**Do not set state synchronously at the top of an Effect.**
`setLoading(true)` or `setNow(Date.now())` as the first statement of an Effect forces an extra render. Seed the value in the `useState` initializer, derive "loading" from the request identity, set it in the handler that starts the work, or read a ticking source through `useSyncExternalStore`. Good example: `apps/desktop/src/renderer/features/workspace/timeline/use-elapsed.ts` (a per-hook clock whose subscription starts the interval; no `setState` in an Effect).
**Why:** a cascading render, and the first paint shows the value from before the Effect.
Lint: `react-hooks/set-state-in-effect` (error). Calls inside subscription callbacks and after `await` are not reported (the `await` form is `no-async-effect`'s).

**Dependencies are not chosen; change the code to shrink them.**
List every reactive value the Effect reads. Never lie to the array and never add a bare `eslint-disable`. To make the Effect run less often:
- depend on primitives (`task.id`, not `task`)
- compute the boolean outside (`const narrow = width < 768`) and depend on that
- use updater functions (`setCount(c => c + 1)`) to drop the state dependency
- move objects and functions that are only used by the Effect inside it, or to module scope
- move non-reactive reads into `useEffectEvent` (Part 3)
- if a dependency comes from a function rebuilt every render (a `create` closure feeding an Effect), stabilise it at the source or call it through `useEffectEvent`
**Why:** a missing dependency is a stale closure. An object dependency reruns the Effect every render (reconnect loops).
```tsx
// BAD: reruns on every parent render because options is a new object
useEffect(() => { const c = connect(options); return () => c.close() }, [options])
// GOOD
const { host, port } = options
useEffect(() => { const c = connect({ host, port }); return () => c.close() }, [host, port])
```
Lint: `react-hooks/exhaustive-deps` (error).

**Read `ref.current` into a local before the cleanup.**
A cleanup that reads `someRef.current` sees the value at teardown, not the one setup used.
**Why:** the cleanup tears down the wrong node or instance.
Lint: `react-hooks/exhaustive-deps`.

**One Effect per synchronization process.**
Split Effects whose setups have unrelated dependencies (a connection keyed by `roomId`, a log keyed by `route`). Do not merge them because they happen to run at the same time.
**Why:** a merged Effect tears down the connection whenever the logging dependency changes.
Lint: none. Check by hand.

---

## 3. `useEffectEvent` (stable in React 19.2)

**Use it for non-reactive reads inside an Effect.**
When an Effect must call the latest callback or read the latest props without resubscribing, wrap that logic: `const onKey = useEffectEvent((id: string) => choose(question, id, false))`. Good example: `useQuestionDigitShortcuts` in `apps/desktop/src/renderer/features/workspace/requests/question-form-hooks.ts` (the keydown listener resubscribes only on `disabled`/`options` and still reads the current `question`).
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
// BAD
useEffect(() => { callbacks.current = { onTitleChange, onNewTab, onShortcut } })
useEffect(() => { callbacks.current.onTitleChange?.(state?.title || url || 'Browser') }, [state?.title, url])
// GOOD
const reportTitle = useEffectEvent((title: string) => onTitleChange?.(title))
const title = state?.title || url || 'Browser'
useEffect(() => { reportTitle(title) }, [title])
```
Done in `browser-preview/use-browser-preview-sync.ts` and `devices/use-device-panel-sync.ts`. Also a candidate: any ref read only inside a subscription the Effect registers (an xterm link handler, a listener).
Keep the ref when the latest value is also called from event handlers or from async work started outside an Effect, e.g. `commands.current` in `checkout-actions/use-checkout-actions.ts`, used by handlers. There, write the ref in `useLayoutEffect` so it is current before passive Effects run.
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
Use the layout variant when the user would see a flicker otherwise: measure and reposition, keep a scroll anchor, pin to bottom. Good example: `useToolOutputFollow` in `apps/desktop/src/renderer/features/workspace/timeline/use-tool-output-follow.ts` keeps the running tool output scrolled to the end.
**Why:** layout Effects block paint, and a `setState` inside one flushes every pending Effect synchronously. Overuse makes typing and scrolling janky.
Lint: `react-hooks/set-state-in-effect` accepts `setState` from a ref measurement in `useLayoutEffect`.

**Never use `useInsertionEffect` in app code.**
It is for CSS-in-JS libraries.
**Why:** it cannot update state and refs are not attached when it runs.
Lint: none.

**Read external mutable sources with `useSyncExternalStore`.**
For matchMedia, `navigator.onLine`, or a module-level store outside Atom, use `useSyncExternalStore(subscribe, getSnapshot)` in a named hook. Do not mirror the value into `useState` from an Effect. Good examples: `apps/desktop/src/renderer/features/workspace/terminal/terminal-command-queue.ts` (module-scope `subscribe`, cached snapshot with a shared `EMPTY`), `apps/desktop/src/renderer/platform/hooks/use-mobile.ts` (matchMedia, formerly an Effect that called `setIsMobile` and started `undefined`), `timeline/use-elapsed.ts` (a clock).
**Why:** the Effect version renders a guessed default first, can tear under concurrent rendering, and fails `set-state-in-effect`.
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
Lint: `react-hooks/set-state-in-effect` and `no-external-store-subscription` catch the Effect version.

**Keep `getSnapshot` cached and `subscribe` stable.**
`getSnapshot` must return the same value (by `Object.is`) until the store changes. Define `subscribe` at module scope, or with `useCallback` keyed on its argument.
**Why:** a fresh object from `getSnapshot` causes an infinite render loop. A new `subscribe` every render unsubscribes and resubscribes on every render. An inline `subscribe` lambda (`useSyncExternalStore(listener => pool.subscribe(listener), ...)`) resubscribes on every render. Fix it with a module-level function or `useCallback(..., [pool])`.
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
- `eslint.config.mjs` (renderer blocks), `scripts/lint/effect-rules.mjs` (`no-effect-in-component`, `no-async-effect`)
- `docs/adr/0036-effect-renderer-composition.md`, `docs/adr/0014-tanstack-router-navigation.md` (no route loaders), `docs/development.md` (renderer state guidance)
- Repo examples cited above under `apps/desktop/src/renderer/`
- Siblings: SKILL.md, state-and-purity.md, effect-atoms.md, react-19.md, lint.md
