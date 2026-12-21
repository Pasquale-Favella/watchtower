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
Reads go through feature hooks returning `Remote<V>` (`useRemote`), commands through `useAtomSet(atom, { mode: 'promise' })` pinned with `pinWindowAtom`. Use transitions, Actions and optimistic state to wrap those promise-returning commands, not to fetch.
**Why:** a second fetch path (`use(fetch())`, router loader, effect + state) does not see `store:changed` invalidation and shows stale data.
Lint: `import-x/no-restricted-paths` + `no-restricted-syntax` keep atoms out of `.tsx`; the rest is by hand.

**No TanStack Router loaders, no `use(fetch(...))`.**
ADR 0014: the router owns route identity only; no `loader`, no `beforeLoad` IPC, no `defaultPreload`. react.dev's "pass a promise from a loader" advice does not apply here.
**Why:** a router cache is a second source of truth unaware of `store:changed`.
Lint: none — check by hand.

**Atom updates are not transition updates.**
Atom values reach React through an external-store subscription. `useSyncExternalStore` updates always render synchronously, even when the write happens inside `startTransition`, so a store update that suspends shows the fallback instead of keeping old UI. Use `isPending` for the command's pending state and keep the atom read non-suspending (the `Remote<V>` shape: `Loading | Ready{refreshing} | Failed`).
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
`use` throws to suspend; a rejected promise goes to the nearest boundary. There is no Error Boundary component in `apps/desktop/src/renderer` today; add one before adding the first suspending data read.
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
During the urgent render it receives the old deferred value; it only skips work if it bails out on equal props. A compiled parent caches the child element, which is enough; under a skipped parent (see "Write code the compiler can compile") wrap the child in `memo(...)`.
**Why:** without a bail-out the child re-renders on every keystroke and the deferral does nothing.
Lint: none — check by hand.

**Pass primitives to `useDeferredValue`.**
`useDeferredValue({ query, page })` is a new object every render and schedules a pointless background render each time. Inside a transition it returns the new value at once; without `initialValue` there is no deferral on mount.
Lint: none — check by hand.

## Activity

**Use `<Activity mode>` instead of `cond && <X />` or `display: none` when hidden UI comes back.**
Hidden children keep React and DOM state (drafts, scroll, xterm buffer), get `display: none`, re-render at low priority, and **have their Effects cleaned up**; showing them re-runs the Effects.
**Why:** `cond &&` loses state on every toggle; `display: none` keeps listeners, timers and polls running while invisible.
```tsx
// today: RightPanel.Surface (right-panel/RightPanel.tsx)
<div style={{ display: visible ? 'flex' : 'none' }} inert={!visible}>{body}</div>
// with Activity
<Activity mode={visible ? 'visible' : 'hidden'}>
  <div role="tabpanel" className="min-h-0 min-w-0 flex-1 flex-col">{body}</div>
</Activity>
```
Lint: none — check by hand.

**Opportunity, not convention: the compound `RightPanel`.**
`right-panel/RightPanel.tsx` keeps visited surfaces mounted: `RightPanel.Root` holds a `mounted` set that it extends during render behind a `has` guard, `RightPanel.Surfaces` renders every visited surface, and `RightPanel.Surface` hides the inactive ones with `display: none` and `inert`. That is the case Activity was stabilised for. Before migrating, audit each surface: every `RightPanelSurfaceDefinition.render(surface, visible)` already receives `visible`, and terminal, browser preview and device surfaces own external resources (xterm, webview, polling) whose Effects would be torn down and rebuilt on every hide.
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
Not list keys, not cache keys, not atom family keys. Call once and suffix for related elements (`surfacePanelId(idPrefix, surface)` / `surfaceTabId` in `right-panel/right-panel-context.ts`, with `idPrefix = useId()` in `RightPanel.Root`). React 19.2 ids look like `_r_1_` and are valid in CSS selectors and `url(#id)`, so `.replace(/:/g, '')` (still in `features/overview/Sparkline.tsx`) is no longer needed.
**Why:** the id "may change during rendering" before mount; keys from it remount rows.
Lint: none — check by hand.

**`flushSync` is a last resort.**
Only for a browser or third-party API that needs the DOM updated before it returns (measure-then-scroll in a widget, `onbeforeprint`). It can force Suspense fallbacks, flushes unrelated pending updates and is a no-op with a warning inside render or an Effect. The renderer uses it nowhere; keep it that way unless a measured bug needs it.
Lint: none — check by hand.

**Portals move DOM, not React ancestry.**
Context flows from the React parent and events bubble through the React tree, so an `onClick` or `onKeyDown` on an ancestor fires for clicks inside a portalled dialog. Use the shadcn/Radix primitives in `apps/desktop/src/renderer/components/ui/` (dialog, popover, select, tooltip...) instead of raw `createPortal`; they handle focus per WAI-ARIA.
**Why:** a keyboard shortcut handler on the conversation pane fires while typing in a dialog.
Lint: none — check by hand.

**Render `<Ctx value={...}>` directly; `use(Ctx)` may be conditional.**
`.Provider` still works; new code may drop it. Contexts stay for subtree configuration (see state-and-purity.md), not data.
Lint: none.

## Memoization and React Compiler

**Current state.** React Compiler is on for the renderer: `babel-plugin-react-compiler` 1.0.0, configured only in the renderer block of `electron.vite.config.ts` as `react({ babel: { plugins: [['babel-plugin-react-compiler', { target: '19' }]] } })` (first Babel plugin; React 19 needs no runtime package). Defaults stay: `compilationMode: 'infer'` (PascalCase components and `useX` hooks) and the default `panicThreshold`, so a function the compiler cannot handle is left as written, never a build failure. Vitest does not use `@vitejs/plugin-react`, so unit tests run uncompiled code. On 2026-11-27 about 890 renderer functions compiled and 31 were skipped. Manual memoization still in the tree: about 250 `useMemo`/`useCallback` sites, kept where identity matters or the compiler skips the function.

**Code must be correct without memoization.**
`useMemo`/`useCallback`/`memo` and the compiler's cache are performance hints; React may drop caches (dev edits, suspend on mount). If removing one changes behaviour, fix the bug: move the object into the Effect, use a functional updater, use `useEffectEvent`, or hold the value in state/a lazily initialised ref.
**Why:** "memo for correctness" breaks when a cache is dropped: effects re-fire, subscriptions loop.
Lint: none — check by hand.

**New code: no manual memoization, except identity for an external system.**
Write plain values and functions; the compiler memoizes them with the dependencies it infers. Write `useMemo`/`useCallback` only when the identity itself feeds something outside React's render: an Effect or subscription dependency, an atom family key or store hook argument, a function a custom hook returns for consumers' deps, a callback ref, or an input a third-party widget compares by identity (the diff `CodeView` items/options/renderers, `LegendList` `extraData`, `Markdown` plugin arrays). `useStableHandler` (`platform/hooks/use-stable-handler.ts`) stays for a handler whose identity must never change; the compiler cannot express that.
**Why:** the compiler's cache is an optimisation it may regroup; a value whose identity drives an external system should say so in code.
```tsx
// BAD: compiled component, identity only reaches render
const label = useMemo(() => provider.toUpperCase(), [provider])
// GOOD: plain code, the compiler memoizes it
const label = provider.toUpperCase()
// GOOD: identity feeds a slot request
const request = useMemo(() => (scope ? { ...scope, number } : null), [scope, number])
const remote = useRemote(detailSlot, request) // the request object is the slot's argument
```
Lint: `react-hooks/use-memo`, `exhaustive-deps`, `preserve-manual-memoization` (error).

**Leave existing memo unless you can prove the compiler covers it, and test.**
Removing one is safe only when the function compiles and the compiler memoizes the value with the same or narrower dependencies; check the compiled output (`_c(` cache scopes) rather than guess, and run the tests. `memo()` on a child is redundant when its parent compiles (the parent caches the JSX element); keep it under a skipped parent.
**Why:** removing memo changes which scope the compiler builds; under a skipped component it removes the only memoization there is.
Lint: none — check by hand.

**Keep existing memo deps complete.**
`preserve-manual-memoization` (error) fails when a manual memo's deps are narrower than what it reads, because the compiler could not preserve it.
**Why:** an incomplete dep list is a stale-value bug and a skipped component.
Lint: `react-hooks/preserve-manual-memoization`.

**Write code the compiler can compile.**
Compiler 1.0 skips the whole component or hook (silently; lint does not report it) when any function inside it, including an async event handler, uses: `try` with `finally` or without `catch`; `throw` inside `try`; a conditional, `&&`/`||`/`??` or `?.` inside `try`/`catch`; `&&=`/`??=`; `yield`; a `String.raw` template with escapes; a default parameter that reads a member (`(v, c = v.length) =>`). Fix: keep `try` blocks to the awaited call and do the rest after (`let closed = false; try { closed = await close() } catch { toast() } if (closed) activate()`), move the async work to a module-level function, spell `x ??= y` as an `if`, hoist raw strings to module constants, default inside the body (`const c = cursor ?? v.length`). Only PascalCase components and `useX` hooks compile, so fix naming instead of adding `'use memo'`.
**Why:** one `finally` in a submit handler turns off memoization for the whole composer.
Lint: none. To list skipped functions, run Babel with the plugin's `logger` option (`logEvent(filename, event)`; `CompileError` events carry the reason and line).
Still skipped (2026-11-27), mostly `try`/`finally` in async handlers: `WorkspaceComposerContent`, `WorkspacePromptInput`, `WorkspaceNewChat`, `WorkspaceImageAnnotation`, `WorkspaceBrowserPreview`, `PromptAnnotationChip`, `QuickAddModal`, the settings panes (aliases, MCP, pricing, privacy, harness add), `PdfPreview`, `MarkdownImage`, `AddProjectPalette`, `WorkspaceDevicePanel`, `SaveSkillButton` and command hooks (`useCheckoutActions`, `useCheckoutNavigation`, side-chat and delegation commands, `usePullRequestCommands`, `useWorkspaceDevices`, `useCreateWorktree`, `useFileExplorerTree`, `useSidebarUpdatesStore`, `useTerminalAdoption`, `usePreviewSource`, `useAction`). Keep their manual memo.

**`'use no memo'` is a temporary, documented escape hatch.**
First statement of the function, plain quotes, with a reason and an issue number; remove after the fix. Use it to bisect: bug disappears with it means a Rules-of-React violation in that component.
```tsx
function TerminalPane(props: TerminalPaneProps) {
  'use no memo' // TODO(#NNN): xterm instance mutated during render
}
```
Lint: none — check by hand.

**Design hooks for the compiler.**
Store hooks return immutable snapshots whose reference changes on update, plus command functions. Test: would `useMemo(() => hook().value, [hook])` freeze the UI? If yes, the API uses interior mutability and the compiler will skip or break its callers.
Lint: `react-hooks/incompatible-library` (warn) for known third-party offenders only.

**Verify the compiler is active.**
After `pnpm exec electron-vite build`, `out/renderer/assets/*.js` contains about 650 `react.memo_cache_sentinel` markers (none without the compiler); DevTools shows a "Memo" badge on compiled components.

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
- https://react.dev/learn/react-compiler/introduction , https://react.dev/learn/react-compiler/installation , https://react.dev/reference/react-compiler/configuration , https://react.dev/reference/react-compiler/logger , https://react.dev/reference/react-compiler/directives/use-no-memo
- https://react.dev/reference/eslint-plugin-react-hooks
- https://react.dev/blog/2025/10/01/react-19-2
- docs/adr/0014-tanstack-router-navigation.md, docs/adr/0036-effect-renderer-composition.md
- electron.vite.config.ts, eslint.config.mjs, package.json
- apps/desktop/src/renderer/features/workspace/right-panel/RightPanel.tsx, right-panel/right-panel-context.ts, right-panel/surface-registry.ts
- apps/desktop/src/renderer/features/workspace/prompt/attachment-preview.tsx, right-panel/FilePanel.tsx, right-panel/file-previews/ExtendedFilePreview.tsx
- apps/desktop/src/renderer/features/workspace/pull-requests/PullRequestDiscussion.tsx
- apps/desktop/src/renderer/platform/hooks/use-remote-query.ts, apps/desktop/src/renderer/platform/atoms/rpc-query.ts, apps/desktop/src/renderer/platform/lib/remote.ts
- node_modules/@effect/atom-react/dist/Hooks.d.ts (`useAtomSuspense`)
