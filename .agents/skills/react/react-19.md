# React 19 / 19.2 client APIs and memoization

What React 19.2 gives you in place of hand-written `isLoading` state, submit handlers, debounce timers and "keep it mounted" tricks, plus the pitfalls of each.
Read it before adding pending/optimistic UI, a form, a Suspense boundary, a lazy chunk, a hidden-but-alive panel, or any `useMemo`/`useCallback`/`memo`.
Watchtower runs react 19.2.8 in a client-only Electron renderer: ignore Server Functions, hydration, streaming, `permalink`.
Data still comes from Effect atoms behind feature store hooks (ADR 0036). These APIs sit on top of that layer; they never replace it.
For effect rules see effects.md; for atom/hook shapes see effect-atoms.md; for lint config see lint.md.

## Stability (react@19.2)

| API | Status | Use here? |
|---|---|---|
| `useActionState`, `useOptimistic`, `<form action>`, `useFormStatus` | Stable (19.0) | Yes |
| `use(promise)`, `use(context)`, `<Ctx value>` without `.Provider` | Stable (19.0) | `use(context)` yes; `use(promise)` only with a cached promise (see below) |
| Async `startTransition`/`useTransition` | Stable (19.0) | Yes |
| `useDeferredValue(value, initialValue)` | Stable (19.0) | Yes |
| `<Activity>`, `useEffectEvent` | Stable (19.2) | Yes |
| `<ViewTransition>`, `addTransitionType` | Canary only, not exported by 19.2 | **No** |
| `<Suspense defer>`, `use(browser())` | Experimental / canary | **No** |

react.dev pages now track 19.3 canary and drop badges: an API whose sandbox pins `19.3.0-canary` is not in our build. Check `node_modules/react` exports before using anything new.

## How these fit the atom data layer

**Atoms own remote data; React 19 APIs own UI timing.**
Reads go through `useRemoteQuery` / feature hooks, commands through `useAtomSet(atom, { mode: 'promise' })` pinned with `pinWindowAtom`. Use transitions, Actions and optimistic state to wrap those promise-returning commands, not to fetch.
**Why:** a second fetch path (`use(fetch())`, router loader, effect + state) does not see `store:changed` invalidation and shows stale data.
Lint: `import-x/no-restricted-paths` + `no-restricted-syntax` keep atoms out of `.tsx`; the rest is by hand.

**No TanStack Router loaders, no `use(fetch(...))`.**
ADR 0014: the router owns route identity only; no `loader`, no `beforeLoad` IPC, no `defaultPreload`. react.dev's "pass a promise from a loader" advice does not apply here.
**Why:** a router cache is a second source of truth unaware of `store:changed`.
Lint: none — check by hand.

**Atom updates are not transition updates.**
Atom values reach React through an external-store subscription. `useSyncExternalStore` updates always render synchronously, even when the write happens inside `startTransition`, so a store update that suspends shows the fallback instead of keeping old UI. Use `isPending` for the command's pending state and keep the atom read non-suspending (the `QuerySnapshot` `status: 'loading' | 'ready'` shape).
**Why:** wrapping an atom write in a transition and expecting "keep old content" gives a spinner flash anyway.
Lint: none — check by hand.

**`useAtomSuspense` exists but is unused; do not introduce it ad hoc.**
`@effect/atom-react` 4.0.5 exports `useAtomSuspense(atom, { suspendOnWaiting, includeFailure })`, which suspends on an `AsyncResult` atom and is the only legitimate "cache" for `use`-style reads here. The codebase convention is snapshot reads; adopting Suspense reads needs a decision (boundaries, error boundaries, ADR), not a one-off.
**Why:** a lone suspending read with no Error Boundary above it turns a query failure into a blank window.
Lint: none — check by hand.

## Actions and transitions

**Wrap promise-returning commands in `useTransition` instead of a manual `isLoading` flag.**
`isPending` is true from the `startTransition` call until every Action in it settles and the result commits. Name a prop that runs inside a transition `action` or `xxxAction`.
**Why:** hand-rolled `setSaving(true) ... finally setSaving(false)` leaks a stuck spinner when the component unmounts or the promise rejects early.
```tsx
// BAD
const [saving, setSaving] = useState(false)
const onSave = async () => { setSaving(true); await setOverride(input); setSaving(false) }
// GOOD
const [isPending, startTransition] = useTransition()
const onSave = () => startTransition(async () => { await setOverride(input) })
```
Lint: none — check by hand.

**After an `await`, wrap state updates in another `startTransition`.**
Only updates scheduled synchronously inside the callback are marked. Updates after `await` or in `setTimeout` are urgent (known 19.x limitation until AsyncContext). Same inside `useActionState` reducers and Action props.
**Why:** the post-await update renders urgently, can force a Suspense fallback and is not covered by `isPending`.
```tsx
// BAD
startTransition(async () => { await execute(request); setTab('done') })
// GOOD
startTransition(async () => {
  await execute(request)
  startTransition(() => setTab('done'))
})
```
Lint: none — check by hand.

**Raw async transitions do not order results.**
Several in-flight `await`s can land out of order. `useActionState` and `<form action>` queue calls sequentially; with plain transitions you own the ordering (AbortController, request id). For reads, `RpcQuerySlot` already drops superseded responses.
**Why:** last-clicked tab shows the first-clicked tab's result.
Lint: none — check by hand.

**Never drive a controlled input through a transition.**
Keep the input state urgent; defer the expensive consumer with `useDeferredValue`.
**Why:** transition updates "can't be used to control text inputs": typing drops characters and the caret jumps.
Lint: none — check by hand.

**Pick the right `startTransition`.**
`useTransition` gives `isPending` and routes errors to the nearest Error Boundary. Module `startTransition` (usable from Effect code or hooks outside components) has no pending flag and sends errors to `window.reportError`. Both run the callback synchronously; both setters are stable, so leave them out of deps.
**Why:** a rejected module-level transition never reaches an Error Boundary and fails silently.
Lint: `react-hooks/exhaustive-deps` knows the identities are stable.

**You can only transition state whose setter you own.**
For a prop or a hook result (including a store hook value), use `useDeferredValue` instead.
Lint: none — check by hand.

## useActionState

**Use it for "submit, then show result or error" instead of useState + isLoading + try/catch.**
Returns `[state, dispatchAction, isPending]`; the reducer `(prev, payload)` may be async and impure (it is not double-invoked in StrictMode). With a form, `FormData` is the second argument. Annotate the state type: the reducer's return must match `initialState`.
**Why:** removes the three-state boilerplate and gets sequential queuing for free.
```tsx
type CommentState = { readonly error: string | null }
const [state, commentAction, isPending] = useActionState<CommentState, FormData>(
  async (_prev, form) => {
    const body = String(form.get('body') ?? '').trim()
    if (!body) return { error: 'Write a comment first.' }
    const sent = await commands.execute({ tag: 'pull-requests:comment', request: { ...scope, number, body } })
    return sent ? { error: null } : { error: 'Comment not sent.' }
  },
  { error: null },
)
```
Lint: none — check by hand.

**Call `dispatchAction` only from `<form action>`, an Action prop or a transition; never in render.**
**Why:** outside a transition `isPending` never updates ("called outside of a transition"); in render it loops ("Cannot update action state while rendering").
Lint: `react-hooks/set-state-in-render` covers setState; coverage of `dispatchAction` unverified — check by hand.

**Return expected errors as state; throw only the unexpected.**
A throw cancels every queued call and rethrows to the nearest Error Boundary. The renderer has no Error Boundary component today, so a throw unmounts up to the root.
**Why:** later submits look "skipped" and the window goes blank.
Lint: none — check by hand.

**Calls are queued, not parallel.**
Four clicks with a 1 s command take ~4 s. Pair with `useOptimistic` for feedback, or use `useTransition` + your own ordering when calls are independent (harness probes call the client directly for this reason). Aborting a queued call does not undo a mutation already sent to main.
Lint: none — check by hand.

## useOptimistic

**Set optimistic state only inside an Action or transition.**
**Why:** outside one it flashes and reverts at once ("optimistic state update occurred outside a Transition"); in render it throws.
```tsx
const [optimisticAliases, removeOptimistic] = useOptimistic(
  aliases,
  (current: readonly Alias[], id: string) => current.filter(a => a.id !== id),
)
const onRemove = (id: string) => startTransition(async () => {
  removeOptimistic(id)
  await removeAlias(id)
})
```
Lint: none — check by hand.

**The real value is the source of truth; never copy optimistic state into it.**
When the transition ends React renders the base value again; on failure the rollback is automatic. Catch the error to show a message.
**Why (atoms):** the base value is an atom snapshot refreshed by `store:changed`. If the refresh lands after the command's promise resolves, the optimistic value drops and the stale snapshot flashes for a frame. Make the command atom resolve after its invalidation is applied, or keep the item marked `pending` instead of hiding it.
Lint: none — check by hand.

**Use a reducer, not an updater, when the base can change mid-flight.**
A push from the main process can replace `aliases` while the Action is pending; React re-runs a reducer on the new base, an updater only sees the start state. Keep the reducer pure; tag optimistic rows `{ ...row, pending: true }`.
Lint: `react-hooks/purity` and `immutability` catch some impure reducers.

## Forms

**Prefer `<form action={fn}>` over `onSubmit` + `preventDefault` for new forms.**
React runs `fn(formData)` in a transition, exposes pending state to `useFormStatus`, orders submissions and works with `useActionState` / `useOptimistic`. Fields can be uncontrolled (`name` + `defaultValue`). `formAction` on a button gives a second submit type. All existing forms (`PullRequestDiscussion.tsx`, `WorkspaceDevicePanel.tsx`, `PullRequestActions.tsx`) use `onSubmit` + `void commands.execute(...).then(...)`: do not mass-migrate, but do not copy that shape into new forms.
**Why:** the `void ... .then(setX)` chain has no pending state, no ordering and sets state after unmount.
Lint: none — check by hand.

**Expect the auto-reset.**
After a successful action, uncontrolled fields reset (also when the reducer *returns* a validation error). To keep a draft, feed it back as `defaultValue` from action state, return the submitted `FormData`, or stay controlled with `onSubmit` + `startTransition`.
**Why:** a rejected comment wipes what the user typed.
Lint: none — check by hand.

**Call `useFormStatus` in a child of the `<form>`, not in the component that renders it.**
**Why:** in the form's own component `pending` is always `false`.
```tsx
function SubmitComment() { const { pending } = useFormStatus(); return <Button type="submit" disabled={pending}>Comment</Button> }
```
Lint: none — check by hand.

## use, Suspense, Error Boundaries

**Never create the promise you pass to `use` during render.**
No `use(fetch(...))`, no `use(p.then(...))`, no async IIFE. A render that suspends before mount keeps no state, so the retry creates a new promise and the fallback loops ("suspended by an uncached promise"). Here the only valid sources are an atom (`useAtomSuspense`) or a promise created in an event handler and stored in state.
**Why:** infinite fallback, duplicated IPC calls.
Lint: none — runtime warning only.

**Do not wrap `use` or child rendering in try/catch; use an Error Boundary.**
`use` throws to suspend; a rejected promise goes to the nearest boundary. There is no Error Boundary component in `src/renderer` today; add one before adding the first suspending data read.
**Why:** "Suspense Exception: This is not a real error!", or a blank window.
Lint: `react-hooks/error-boundaries` (error).

**Do not read `promise.status`/`.value` yourself; always call `use(p)`.**
`use` may sit in `if`/loops; it may not be skipped based on the promise's own state.
Lint: `react-hooks/rules-of-hooks` allows conditional `use`; the status check is by hand.

**Place Suspense boundaries at designed loading states.**
Everything inside one boundary reveals together; reveals are throttled to one per 300 ms. Put `key={identity}` on a boundary that must show the fallback when switching to different content (another conversation, another checkout).
**Why:** a transition otherwise keeps the old project's content under the new selection.
Lint: none — check by hand.

## useDeferredValue vs debounce

**Use `useDeferredValue` to keep typing responsive when a subtree is slow to render; keep debounce for limiting requests.**
Deferral has no fixed delay and the background render is interruptible; it does not reduce IPC calls.
**Why:** debounce still blocks the main thread when it fires and adds latency on fast machines; deferral alone floods a query slot.
```tsx
const [filter, setFilter] = useState('')
const deferredFilter = useDeferredValue(filter)
const stale = filter !== deferredFilter
<Input value={filter} onChange={e => setFilter(e.target.value)} />
<FileTree filter={deferredFilter} className={stale ? 'opacity-60' : undefined} />
```
Lint: none — check by hand.

**The slow child must be `memo`ized.**
During the urgent render it receives the old deferred value; it only skips work if it bails out on equal props. Without the compiler that means `memo(...)`.
**Why:** without `memo` the child re-renders on every keystroke and the deferral does nothing.
Lint: none — check by hand.

**Pass primitives to `useDeferredValue`.**
`useDeferredValue({ query, page })` is a new object every render and schedules a pointless background render each time. Inside a transition it returns the new value at once; without `initialValue` there is no deferral on mount.
Lint: none — check by hand.

## Activity

**Use `<Activity mode>` instead of `cond && <X />` or `display: none` when hidden UI comes back.**
Hidden children keep React and DOM state (drafts, scroll, xterm buffer), get `display: none`, re-render at low priority, and **have their Effects cleaned up**; showing them re-runs the Effects.
**Why:** `cond &&` loses state on every toggle; `display: none` keeps listeners, timers and polls running while invisible.
```tsx
// today: WorkspaceRightPanel.tsx
<div style={{ display: visible ? 'flex' : 'none' }} inert={!visible}>{body}</div>
// with Activity
<Activity mode={visible ? 'visible' : 'hidden'}>
  <div role="tabpanel" className="min-h-0 min-w-0 flex-1 flex-col">{body}</div>
</Activity>
```
Lint: none — check by hand.

**Opportunity, not convention: `WorkspaceRightPanel`.**
`right-panel/WorkspaceRightPanel.tsx` keeps visited surfaces mounted with a `mountedSurfaces` set (line 98, adjusted during render at 119-121) and hides them with `display: none` (line 295). That is the case Activity was stabilised for. Before migrating, audit each surface: `renderSurface(surface, visible)` already passes `visible`, and terminal, browser preview and device surfaces own external resources (xterm, webview, polling) whose Effects would be torn down and rebuilt on every hide.
**Why:** a surface that opens its connection in an Effect without a cheap re-create path will reconnect on each tab switch.
Lint: none — check by hand.

**Treat "hidden" as unmounted for Effects; pause DOM media in a layout-effect cleanup.**
Teardown belongs in cleanup, never "runs once on mount". The DOM survives, so `<video>`/`<audio>`/`<webview>` keep playing unless paused in `useLayoutEffect` cleanup. StrictMode (on in all three window entries) simulates the hide/show cycle in dev.
**Why:** audio from a hidden browser preview; a subscription opened in a mount-only effect that never reopens.
Lint: none — check by hand.

**Hidden pre-render only prefetches Suspense data and `lazy` chunks.**
Hidden children render without Effects, so effect-based loading does not start. Atom snapshot reads do subscribe during render.
Lint: none — check by hand.

## Other APIs

**Declare `lazy()` at module scope and put an Error Boundary above it.**
Inside a component it creates a new type each render and remounts the subtree. Repo examples are correct on scope (`attachment-preview.tsx`, `right-panel/FilePanel.tsx`, `right-panel/file-previews/ExtendedFilePreview.tsx`) but have only `<Suspense>`, no boundary: a failed chunk load rejects to the root. Switch to a lazy view inside a transition to avoid hiding visible UI.
**Why:** state loss on every render; blank window on chunk failure.
Lint: `react-hooks/static-components` for component types created in render; `lazy` coverage unverified.

**`useId` is for accessibility attributes only.**
Not list keys, not cache keys, not atom family keys. Call once and suffix for related elements (`${idPrefix}-panel-${surface}` in `WorkspaceRightPanel.tsx`). React 19.2 ids look like `_r_1_` and are valid in CSS selectors and `url(#id)`, so `.replace(/:/g, '')` (still in `features/overview/Sparkline.tsx`) is no longer needed.
**Why:** the id "may change during rendering" before mount; keys from it remount rows.
Lint: none — check by hand.

**`flushSync` is a last resort.**
Only for a browser or third-party API that needs the DOM updated before it returns (measure-then-scroll in a widget, `onbeforeprint`). It can force Suspense fallbacks, flushes unrelated pending updates and is a no-op with a warning inside render or an Effect. The renderer uses it nowhere; keep it that way unless a measured bug needs it.
Lint: none — check by hand.

**Portals move DOM, not React ancestry.**
Context flows from the React parent and events bubble through the React tree, so an `onClick` or `onKeyDown` on an ancestor fires for clicks inside a portalled dialog. Use the shadcn/Radix primitives in `src/renderer/components/ui/` (dialog, popover, select, tooltip...) instead of raw `createPortal`; they handle focus per WAI-ARIA.
**Why:** a keyboard shortcut handler on the conversation pane fires while typing in a dialog.
Lint: none — check by hand.

**Render `<Ctx value={...}>` directly; `use(Ctx)` may be conditional.**
`.Provider` still works; new code may drop it. Contexts stay for subtree configuration (see state-and-purity.md), not data.
Lint: none.

## Memoization and React Compiler

**Current state.** No compiler: `electron.vite.config.ts` renderer plugins are `[react(), tailwindcss()]` with `@vitejs/plugin-react` ^5 and no `babel-plugin-react-compiler`. The react-hooks 7.1.1 `flat['recommended-latest']` preset is on, so every compiler-derived rule (`refs`, `purity`, `immutability`, `static-components`, `set-state-in-render`, `set-state-in-effect`, `globals`, `use-memo`, `preserve-manual-memoization`) runs at error and has zero hits (lint.md). Manual memoization: about 265 sites (125 `useMemo`, 140 `useCallback`, 1 `memo` in non-test renderer code, 2026-11-27).

**Code must be correct without memoization.**
`useMemo`/`useCallback`/`memo` are performance hints; React may drop caches (dev edits, suspend on mount). If removing one changes behaviour, fix the bug: move the object into the Effect, use a functional updater, use `useEffectEvent`, or hold the value in state/a lazily initialised ref.
**Why:** "memo for correctness" is the first thing that breaks under the compiler or a dropped cache: effects re-fire, subscriptions loop.
Lint: none — check by hand.

**Without the compiler, memoize for one of these reasons only.**
(a) A measured slow calculation (~1 ms+ in a production build) with rarely changing inputs. (b) A prop to a `memo` child, including a `useDeferredValue` consumer. (c) A dependency of an Effect, another memo, or an atom family key / store hook argument whose identity matters. (d) A function returned from a custom hook (feature store hooks return commands consumers put in deps). Otherwise write plain code.
**Why:** one always-new prop defeats the memo below it; unmotivated memo is noise that hides missing deps.
```tsx
// BAD: identity irrelevant, cheap
const label = useMemo(() => provider.toUpperCase(), [provider])
// GOOD: identity feeds an effect / slot request
const request = useMemo(() => (scope ? { ...scope, number } : null), [scope, number])
const query = useRemoteQuery(pullRequestQuery, request, key)
```
Lint: `react-hooks/use-memo` (no return value), `exhaustive-deps` (error).

**Remove the need first.**
Move objects and functions inside the Effect or outside the component; use `setX(x => ...)` to shrink deps; pass JSX as `children`; keep transient state local (see state-and-purity.md). Never call `useMemo` in a loop: extract a child.
Lint: none — check by hand.

**Keep existing memo deps complete.**
`preserve-manual-memoization` (error) fails when a manual memo's deps are narrower than what it reads, because the compiler could not preserve it.
**Why:** an incomplete dep list is a stale-value bug today and a skipped component tomorrow.
Lint: `react-hooks/preserve-manual-memoization`.

**If the compiler is adopted.**
Setup (plugin-react 5.x): `npm i -D babel-plugin-react-compiler`, then in `electron.vite.config.ts` renderer only: `react({ babel: { plugins: ['babel-plugin-react-compiler'] } })`. It must run first in the Babel pipeline. With plugin-react 6+ the inline `babel` option is gone: use `@rolldown/plugin-babel` with `reactCompilerPreset()`. Keep defaults: `compilationMode: 'infer'`, `panicThreshold: 'none'`, target 19. Verify with the "Memo" badge in DevTools or `react/compiler-runtime` imports in the output.
Then: do not add manual memo in new code (keep `useMemo` only when an Effect must not re-fire); leave existing memo in place and remove it only with tests; `memo()` becomes unnecessary for most children. Only PascalCase components and `useX` hooks are compiled, so fix naming instead of adding `'use memo'`.
**Why:** removing memo can change compiled output; badly named functions get no optimisation.
Lint: `react-hooks/config`, `react-hooks/gating` validate compiler options once configured.

**`'use no memo'` is a temporary, documented escape hatch.**
First statement of the function, plain quotes, with a reason and an issue number; remove after the fix. Use it to bisect: bug disappears with it means a Rules-of-React violation in that component.
```tsx
function TerminalPane(props: TerminalPaneProps) {
  'use no memo' // TODO(#NNN): xterm instance mutated during render
}
```
Lint: none — check by hand.

**Design hooks for the compiler now.**
Store hooks return immutable snapshots whose reference changes on update, plus command functions. Test: would `useMemo(() => hook().value, [hook])` freeze the UI? If yes, the API uses interior mutability and the compiler will skip or break its callers.
Lint: `react-hooks/incompatible-library` (warn) for known third-party offenders only.

## Sources

- https://react.dev/reference/react/useActionState
- https://react.dev/reference/react/useOptimistic
- https://react.dev/reference/react-dom/components/form
- https://react.dev/reference/react-dom/hooks/useFormStatus
- https://react.dev/reference/react/use
- https://react.dev/reference/react/Suspense
- https://react.dev/reference/react/useTransition
- https://react.dev/reference/react/startTransition
- https://react.dev/reference/react/useDeferredValue
- https://react.dev/reference/react/Activity
- https://react.dev/reference/react/lazy
- https://react.dev/reference/react/useId
- https://react.dev/reference/react-dom/flushSync
- https://react.dev/reference/react-dom/createPortal
- https://react.dev/reference/react/useSyncExternalStore
- https://react.dev/reference/react/useMemo , https://react.dev/reference/react/useCallback , https://react.dev/reference/react/memo
- https://react.dev/learn/react-compiler/introduction , https://react.dev/learn/react-compiler/installation , https://react.dev/reference/react-compiler/directives/use-no-memo
- https://react.dev/reference/eslint-plugin-react-hooks
- https://react.dev/blog/2025/10/01/react-19-2
- docs/adr/0014-tanstack-router-navigation.md, docs/adr/0036-effect-renderer-composition.md
- electron.vite.config.ts, eslint.config.mjs, package.json
- src/renderer/features/workspace/right-panel/WorkspaceRightPanel.tsx
- src/renderer/features/workspace/attachment-preview.tsx, right-panel/FilePanel.tsx, right-panel/file-previews/ExtendedFilePreview.tsx
- src/renderer/features/workspace/pull-requests/PullRequestDiscussion.tsx
- src/renderer/stores/hooks/use-remote-query.ts, src/renderer/stores/atoms/rpc-query.ts
- node_modules/@effect/atom-react/dist/Hooks.d.ts (`useAtomSuspense`)
