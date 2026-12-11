# State, identity, purity, refs, context

Rules for what goes in React state and how it is shaped, how React decides an instance is "the same", what render may and may not do, when a ref is right, and when context is right.
Read this before adding a `useState`/`useReducer`, a `key`, a `useRef`, a `createContext`, or when a value "goes stale", an input loses its text, or state shows up on the wrong row.
Effects are in [effects.md](effects.md); shared/remote state (atoms, store hooks, query slots) is in [effect-atoms.md](effect-atoms.md); lint setup is in [lint.md](lint.md).
Repo baseline: React 19.2 with React Compiler 1.0 on the renderer (react-19.md, "Memoization and React Compiler"); the compiler-derived lints (`refs`, `purity`, `immutability`, `globals`, `static-components`, `set-state-in-render`) run at error and the renderer has zero hits. Keep it that way.

## 1. Where state lives

**Local interaction state stays in React; shared state goes in atoms.**
Dialog open, form drafts, hover, selection inside one view, editing flags: `useState`/`useReducer` in the component. State shared across components or windows, persisted, or loaded from main: an atom behind a feature store hook. `.tsx` files may not import atoms or `@effect/atom-react`.
**Why:** a local flag pushed into an atom outlives the view and leaks between tasks; shared state kept in `useState` forks into two copies that drift.
Lint: `import-x/no-restricted-paths` + `no-restricted-syntax` (component block in `eslint.config.mjs`, locked by `tests/lint-boundaries.test.ts`); local-vs-shared choice is by hand.

**Never mirror an atom or query result into `useState`.**
Read the store hook value during render. If you need to accumulate pages or adjust it, do that in the hook/atom, not in a component effect.
**Why:** the copy lags one render and races with `store:changed` invalidation. This was most of the old `set-state-in-effect` baseline; the transcript pages now accumulate in an atom (`conversationTranscriptAtom`).
Lint: `react-hooks/set-state-in-effect` (error), `react-you-might-not-need-an-effect/no-derived-state`.

**Lift to the closest common parent when two siblings must agree.**
Remove both local copies, keep one in the parent, pass value + handler down. If the "parent" is a different feature or window, it is an atom instead.
Lint: none, check by hand.

## 2. State structure

**Derive, don't store.**
If a value can be computed from props, state or store-hook values, compute it in render. The compiler memoizes it; add `useMemo` only when its identity feeds an external system (react-19.md).
**Why:** a stored derived value needs updating in every handler; one missed path shows stale counts.
```tsx
// BAD
const [visibleTasks, setVisibleTasks] = useState<Task[]>([])
useEffect(() => setVisibleTasks(tasks.filter(t => !t.archived)), [tasks])
// GOOD
const visibleTasks = tasks.filter(t => !t.archived)
```
Lint: `react-hooks/set-state-in-effect` catches the effect variant; plain redundant state: none, check by hand.

**Don't copy props into state.**
`useState(prop)` reads the prop once; later changes are ignored. Use the prop. If ignoring updates is intended, name it `initialX`/`defaultX`.
**Why:** a parent switches `conversationId` and the child keeps showing the old one.
```tsx
// BAD
function TitleField({ title }: { title: string }) { const [value, setValue] = useState(title) }
// GOOD (intentional seed, name says so; reset with key, see section 4)
function TitleField({ initialTitle }: { initialTitle: string }) { const [value, setValue] = useState(initialTitle) }
```
Lint: none, check by hand.

**One status union instead of parallel booleans.**
If flags cannot all be true together, replace them with a discriminated union; derive booleans as constants. Fields that only exist in one status belong to that variant.
**Why:** `isSending && isSent` both true after one missed setter; `error` left non-null after success.
```tsx
// BAD
const [isSaving, setIsSaving] = useState(false)
const [error, setError] = useState<string | null>(null)
// GOOD
type Save = { kind: 'idle' } | { kind: 'saving' } | { kind: 'failed'; message: string }
const [save, setSave] = useState<Save>({ kind: 'idle' })
const isSaving = save.kind === 'saving'
```
For remote data the feature hook already returns a `Remote<V>` (`platform/lib/remote.ts`: `Loading | Ready{data, refreshing, staleError} | Failed{error}`); render it with `<RemoteBoundary>` or switch on `_tag`, never rebuild `isLoading` in state. `QuerySnapshot` / `useRemoteQuery` are the older adapter still behind some workspace and settings stores: do not add users. Exhaustive switch: `const _never: never = save` in `default`.
Lint: none, check by hand.

**Store ids, not object copies.**
Keep `selectedId` and look the item up in render. Multi-select: a `ReadonlySet<Id>`, copied before each change.
**Why:** a stored object copy goes stale after the list refreshes (old title, old status) and `===` checks fail after any immutable update.
```tsx
// BAD
const [selected, setSelected] = useState<Conversation | null>(null)
// GOOD
const [selectedId, setSelectedId] = useState<ConversationId | null>(null)
const selected = conversations.find(c => c.id === selectedId) ?? null
const [checked, setChecked] = useState<ReadonlySet<FileId>>(() => new Set())
const toggle = (id: FileId) =>
  setChecked(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next })
```
Lint: none, check by hand.

**Group what always changes together; flatten what nests.**
Two values always set together become one object (`{ x, y }`), replaced whole: `setPos({ ...pos, x })`. Trees become `Record<Id, { ...; childIds: Id[] }>` so an update touches one entry, not every ancestor. Per-entity drafts: `Record<Id, string>` read by the current id.
**Why:** `setPos({ x })` silently drops `y`; nested immutable updates copy the whole chain and get one level wrong.
Lint: none, check by hand.

## 3. Updates

**State is a snapshot per render.**
`setX` affects the next render; `x` keeps its old value for the rest of the handler and inside any closure created this render. Need the new value now: compute it into a local first.
**Why:** `setCount(count + 1)` three times adds 1; a timeout logs the value from when it was scheduled.
Lint: none, check by hand.

**Use an updater when the next value depends on the previous one.**
`setN(n => n + 1)`, always for multiple updates in one event and for updates from async callbacks or timers. Clamp in the updater: `setPage(p => Math.min(p + 1, last))`.
**Why:** async code closing over stale state overwrites newer updates.
Lint: none, check by hand.

**Replace, never mutate.**
No `push`/`splice`/`sort`/`reverse`/property assignment on state, nested state, props or hook return values. Use spread, `map`, `filter`, `toSorted`. Spread is shallow: update nested items with `map(i => i.id === id ? { ...i, done } : i)`. Mutating a value created in this render or handler is fine.
**Why:** `setItems(items)` with the same reference is skipped (`Object.is`), so nothing repaints; mutation also corrupts memoized values and past snapshots.
```tsx
// BAD
rows.sort(byDate); setRows(rows)
// GOOD
setRows(prev => prev.toSorted(byDate))
```
Lint: `react-hooks/immutability`.

**Initializers, updaters and reducers are pure.**
StrictMode calls them twice in dev (all three renderer entries use StrictMode: `src/renderer/main.tsx`, `orb/main.tsx`, `orb/panel-main.tsx`). No ids, timestamps, storage writes, logging-as-behaviour or IPC inside them. Generate ids/timestamps in the event handler and put them in the action.
**Why:** a reducer that calls `crypto.randomUUID()` or bumps a module counter produces two different ids for one action; a toast in an updater fires twice.
```ts
// GOOD
dispatch({ type: 'attachment_added', id: crypto.randomUUID(), file })
function reduce(state: Draft, action: Action): Draft {
  switch (action.type) {
    case 'attachment_added': return { ...state, attachments: [...state.attachments, { id: action.id, file: action.file }] }
    case 'cleared': return emptyDraft
    default: { const _never: never = action; return state }
  }
}
```
Lint: `react-hooks/purity` catches known impure calls in render scope; inside reducers/updaters: check by hand.

**Pass the initializer, not its result.**
`useState(readScrollAnchor)` or `useState(() => readScrollAnchor(id))`, not `useState(readScrollAnchor(id))`, which runs every render. `useReducer(reducer, arg, init)` likewise (`timeline/TimelineScroller.tsx` passes `initialTimelineFollow`). Storing a function: `useState(() => fn)`.
Lint: none, check by hand.

**Reach for `useReducer` when handlers share update logic.**
Many handlers touching the same state, or one variable's next value depending on another: one reducer. Actions describe what happened (`'message_sent'`), one per interaction, not `set_field` x5. Every case returns complete state.
Lint: none, check by hand.

**Adjusting state on prop change: derive, then key, then event, then guarded set-in-render.**
Prefer removing the state; else reset with `key`; else update in the handler that changed the input. Last resort: compare against a stored previous value during render and set state conditionally, only for the component rendering. Repo instance: `conversation/WorkspaceChatColumn.tsx` moves `afterConversationId` to the page that holds the selected Conversation during render, guarded by `selectionPage !== afterConversationId`.
**Why:** unconditional set-in-render loops ("Too many re-renders"); an effect-based adjustment paints one frame of wrong state.
Lint: `react-hooks/set-state-in-render` (unconditional only), `react-you-might-not-need-an-effect/no-adjust-state-on-prop-change` and `no-reset-all-state-on-prop-change` for the effect forms.

## 4. Identity: position, type, key

**State belongs to a position in the rendered tree.**
Same component type at the same position keeps state; a different type there, or a different wrapper element above it, destroys the subtree. Keep one tree and toggle siblings with `cond ? <X/> : null` so stable children keep their slot.
**Why:** switching `<section>` to `<div>` around a composer, or moving it from child 2 to child 1 between branches, wipes the typed prompt.
Lint: none, check by hand.

**Use `key` to reset on identity change.**
Give a per-entity subtree `key={entityId}` so switching entity gives fresh state and DOM. Repo instances: `WorkspaceView.tsx` (`key={navigation.taskId}` on `WorkspaceChatColumn`), `WorkspaceConversation.tsx` (`key={conversationId}`). To keep state for hidden entities instead, lift it into a map keyed by id, or use `<Activity mode="hidden">` (see [react-19.md](react-19.md)).
**Why:** without a key a draft typed in task A is sent from task B; a detail form keeps the previous entity's values.
```tsx
// BAD
useEffect(() => { setDraft('') }, [taskId])
// GOOD
<TaskComposer key={taskId} taskId={taskId} />
```
Lint: `react-you-might-not-need-an-effect/no-reset-all-state-on-prop-change` catches the effect form.

**List keys are stable entity ids.**
Use the domain id (`conversation.id`, `tool.toolCallId`, `row.sessionId`). Index keys are fine only for static, never-reordered, stateless lists (skeleton rows). Never generate keys in render.
**Why:** after insert/remove/sort, index keys move expanded state, input text and focus to the wrong row; `Math.random()` keys remount every row on every render.
Lint: `react-hooks/purity` catches `Math.random()`/`crypto.randomUUID()` in render; `@eslint-react/no-array-index-key`, `no-missing-key` and `jsx-no-key-after-spread` are errors (skeleton lists need a stable-id workaround, not a disable).

**Never define a component inside another component or function.**
Declare components and hooks at module top level; pass data as props or children. Pick between components with module-level references (`const Row = compact ? CompactRow : FullRow`). No factories (`makeRow(variant)` returning a component, `createUseQuery(slot)` returning a hook) called from render.
**Why:** each render creates a new type, so React unmounts and remounts the subtree: focus lost, state reset, effects re-run.
```tsx
// BAD
function DiffTab({ path }: { path: string }) {
  function Header() { return <h2>{path}</h2> }
  return <Header />
}
// GOOD
function DiffHeader({ path }: { path: string }) { return <h2>{path}</h2> }
function DiffTab({ path }: { path: string }) { return <DiffHeader path={path} /> }
```
Lint: `react-hooks/static-components`. Factories: `@eslint-react/no-nested-lazy-component-declarations` covers `lazy` only (`component-hook-factories` was removed in 7.1.0 despite react.dev listing it); check the rest by hand.

**Never call a component as a function.**
`<TaskCard task={t} />`, never `{TaskCard({ task: t })}`.
**Why:** its hooks become the caller's hooks, so calling it in a loop or branch breaks the Rules of Hooks, and it has no identity of its own for state or DevTools.
Lint: `react-hooks/capitalized-calls` (error, opted in by the repo config).

## 5. Purity and Rules of React

**Render is idempotent.**
Components, hooks, `useMemo` callbacks: same props/state/context give the same JSX and no observable side effects. No `Date.now()`, `new Date()`, `Math.random()`, `crypto.randomUUID()`, `performance.now()`, DOM writes, storage writes, IPC or `void command()` in the render body. Side effects go in event handlers first, effects last.
**Why:** React may render twice (StrictMode), discard a render, or pre-render hidden content; an impure render shows different values per pass or fires a command twice.
```tsx
// BAD
function Elapsed({ startedAt }: { startedAt: number }) { return <span>{formatDuration(Date.now() - startedAt)}</span> }
// GOOD: a ticking clock is an external store; subscribing starts the interval (timeline/use-elapsed.ts)
const now = useSyncExternalStore(clock.subscribe, clock.getSnapshot)
```
`useState(() => crypto.randomUUID())` for a stable per-instance id is allowed (or `useId` for DOM ids).
Lint: `react-hooks/purity`, `react-hooks/unsupported-syntax`.

**No module-level writes during render.**
Never assign a module variable, a cache `Map`, or `window.x` in render, and never let components talk through one.
**Why:** render order is not guaranteed and renders can be thrown away; the cache keeps entries from renders that never committed, and the reader sees the previous instance's value.
Lint: `react-hooks/globals`.

**Props, hook arguments, hook results and values already passed to JSX are frozen.**
Copy before changing. Don't mutate an object after putting it in JSX; build a second object.
**Why:** a memoized hook result mutated in place changes every consumer's value without a re-render.
Lint: `react-hooks/immutability`.

**Rules of Hooks.**
Hooks only at the top level of components and `use*` functions, before any early return; never in conditions, loops, callbacks, `try`, or module scope. Put the condition inside the hook or in the argument (`useRemote(slot, enabled ? request : null)`, `useWorkspaceBranches(enabled ? request : null)`). Need state per item: extract a component. `use()` is the one hook that may be conditional (not inside `try`). Never pass a hook as a value or prop.
Lint: `react-hooks/rules-of-hooks`.

## 6. Refs

**A value that affects output is state, not a ref.**
Refs hold what render never reads: timer ids, DOM nodes, third-party instances (xterm, editor), "in-flight" bookkeeping, high-frequency values written straight to the DOM.
**Why:** changing `ref.current` doesn't re-render, so the UI keeps showing the old value.
Lint: `react-hooks/refs`.

**Don't read or write `ref.current` during render.**
Read/write in handlers, effects, or callbacks. Only exception: lazy init behind a null check (`if (ref.current === null) ref.current = new Pool()`), or a getter called from handlers: `const getPool = () => (poolRef.current ??= new Pool())`. The "latest value" assignment `ref.current = props.onChange` in the render body is a violation; use `useEffectEvent` for effect callbacks (see [effects.md](effects.md)).
**Why:** `ref.current` is null on first render and stale during updates; render that depends on it is not reproducible.
```tsx
// BAD
const lastSeen = useRef(0)
lastSeen.current = messages.length
return <Badge count={messages.length - lastSeen.current} />
// GOOD
const [lastSeen, setLastSeen] = useState(0)
const unread = messages.length - lastSeen
```
The lint treats anything named `ref` or `*Ref` touching `.current` as a ref; rename plain objects that aren't refs.
Lint: `react-hooks/refs`.

**Use a ref, not a local or module variable, for per-instance mutable handles.**
A `let timer` in the component body resets every render; a module `let timer` is shared by every instance (two terminals, two windows' worth of panes).
Lint: `react-hooks/globals` for the module write in render; otherwise none, check by hand.

**`ref` is a plain prop in React 19.**
Function components take `ref` in props; don't add `forwardRef`. Type it `ref?: Ref<HTMLDivElement>`. Callback refs may return a cleanup, and StrictMode runs an extra setup/cleanup, so clean up whatever the callback registers. A one-off job on a rendered node (focus, scroll into view, observe) belongs in a callback ref rather than an Effect with a ref object (effects.md, "Focus, scroll, measure, observe").
**Why:** `forwardRef` is dead weight; a callback ref that adds a listener without cleanup leaks one per remount.
Lint: `no-restricted-syntax` bans `forwardRef` and `React.FC`; cleanup in callback refs: by hand.

**Touch React-owned DOM non-destructively.**
Focus, scroll, measure, select, play/pause. Never add, remove or reorder children of a node React renders. Need the DOM updated before measuring in the same handler: `flushSync(() => setRows(next))`, then measure.
**Why:** React reconciles against the tree it expects and crashes or duplicates nodes it didn't create.
Lint: none, check by hand.

**Prefer props over imperative handles.**
`useImperativeHandle` only for what can't be a prop: `focus`, `scrollIntoView`, `getSelection`, editor reads (`WorkspacePromptEditor.tsx` is this shape). Open/close is a prop (`open` + `onOpenChange`). `WorkspaceAgentPicker.tsx` exposes `open`/`openEffort`; don't copy that shape into new code.
**Why:** an imperative `open()` leaves parent and child each believing they own visibility; a controlled prop has one owner.
Lint: none, check by hand.

## 7. Context

**Props, then `children`, then context.**
Prop drilling through two or three layers is fine and explicit. If middle layers only forward, take `children` instead. Context is for configuration that distant parts of one subtree need and that rarely changes. Repo contexts follow this: `MarkdownNavigationContext`, `TimelineRoutesContext`, `ReviewOwnerContext`, `PromptMessageAttachmentsContext`, `WorkspaceQueryScopeContext` (re-points query slots for side chats), plus shadcn `Sidebar`/`Chart`.
**Why:** context for data turns every change into a re-render of all consumers, bypassing `memo`, and hides where data comes from.
Lint: none, check by hand.

**Don't build a context for router or store data.**
TanStack Router owns navigation; the atom registry (provided once in `src/renderer/app/renderer-root.tsx`) owns shared state. Domain data reaches components through feature store hooks, not a new provider.
**Why:** a parallel context is a second cache that misses `store:changed` invalidation.
Lint: none, check by hand.

**React 19 provider syntax; context modules at top level.**
`createContext` in its own module (`side-chat/scope-context.ts`, `timeline/timeline-routes.ts`). Provide with `<Ctx value={v}>`; `<Ctx.Provider>` is legacy and banned by `no-restricted-syntax` everywhere except the vendored `components/ui/**` (shadcn: don't churn them, don't copy). Read with `useContext` (or `use`), never `Ctx.Consumer`. For required contexts: `createContext<T | null>(null)` plus a `useX()` that throws when null.
**Why:** the default value is used only when no provider is above; a forgotten provider silently yields the default instead of failing.
Lint: `no-restricted-syntax` (`<X.Provider>`).

**Context values must be stable.**
An inline object or arrow in `value` is new every render, so every consumer re-renders. Memoize (`useMemo` for the object, `useCallback` for functions; keep them manual even in compiled components, since `no-unstable-context-value` does not know about the compiler and every consumer depends on the identity) or split into separate contexts. Good: `WorkspaceConversation.tsx` memoizes `navigation` before `<MarkdownNavigationContext value={navigation}>`; `side-chat/SideChatPane.tsx` memoizes `timelineRoutes` before `<TimelineRoutesContext value={timelineRoutes}>`. Bad: `value={{ openDiff, runShellCommand }}` inline.
**Why:** the whole timeline under the provider re-renders on every parent render even when nothing changed.
```tsx
// BAD
<TimelineRoutesContext value={{ openDiff, runShellCommand }}>
// GOOD
const routes = useMemo(() => ({ openDiff, runShellCommand }), [openDiff, runShellCommand])
<TimelineRoutesContext value={routes}>
```
Lint: `@eslint-react/no-unstable-context-value` (error).

**`useContext` reads the nearest provider above the caller.**
A provider rendered by a component does not affect that same component's `useContext`. Move the consumer into a child.
Lint: none, check by hand.

## Sources

- https://react.dev/learn/choosing-the-state-structure
- https://react.dev/learn/sharing-state-between-components
- https://react.dev/learn/state-as-a-snapshot
- https://react.dev/learn/queueing-a-series-of-state-updates
- https://react.dev/learn/updating-objects-in-state
- https://react.dev/learn/updating-arrays-in-state
- https://react.dev/learn/extracting-state-logic-into-a-reducer
- https://react.dev/learn/preserving-and-resetting-state
- https://react.dev/learn/keeping-components-pure
- https://react.dev/learn/referencing-values-with-refs
- https://react.dev/learn/manipulating-the-dom-with-refs
- https://react.dev/learn/passing-data-deeply-with-context
- https://react.dev/reference/rules
- https://react.dev/reference/react/useState
- https://react.dev/reference/react/useReducer
- https://react.dev/reference/react/useRef
- https://react.dev/reference/react/useImperativeHandle
- https://react.dev/reference/react/useContext
- https://react.dev/reference/eslint-plugin-react-hooks
- `docs/adr/0036-effect-renderer-composition.md` (store hooks, no mirroring, React keeps interaction-local state)
- `docs/development.md` (renderer state guidance, "Components retain local interaction state")
- `eslint.config.mjs`, `tests/lint-boundaries.test.ts`
- `src/renderer/app/renderer-root.tsx`, `src/renderer/features/workspace/WorkspaceView.tsx`, `src/renderer/features/workspace/conversation/WorkspaceConversation.tsx`, `src/renderer/features/workspace/side-chat/SideChatPane.tsx`, `src/renderer/features/workspace/conversation/WorkspaceChatColumn.tsx`
