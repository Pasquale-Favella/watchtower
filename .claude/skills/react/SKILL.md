---
name: react
description: React 19.2 rules for the watchtower renderer — when an Effect is wrong and what replaces it, state structure, purity, Effect atoms as the data layer, React 19 APIs, and the lint rules that enforce them. Use when writing, reviewing or refactoring any React component or hook under apps/desktop/src/renderer, when about to write useEffect, useState, useRef, useMemo or useCallback, or when a react-hooks lint rule fires.
---

# React in watchtower

The renderer is React 19.2 on top of Effect v4 atoms. Atoms own data, subscriptions and commands; React renders snapshots and handles interaction. Most bugs in this codebase come from crossing that line: copying atom values into `useState`, running logic in a `useEffect` that belongs in an event handler, or fetching in a component.

Read this file before touching any `.tsx` or `use-*.ts` file under `apps/desktop/src/renderer`. Open the reference that matches the task:

| You are about to... | Read |
|---|---|
| write or keep a `useEffect` / `useLayoutEffect`, or write a custom hook | [effects.md](effects.md) |
| add `useState`, `useReducer`, `useRef`, context, keys, or reset state | [state-and-purity.md](state-and-purity.md) |
| load remote data, call a command, subscribe to IPC events, poll, share state across components | [effect-atoms.md](effect-atoms.md) |
| handle a form, a pending state, an optimistic update, hidden panels, `useMemo`/`useCallback` | [react-19.md](react-19.md) |
| fix a lint error, add a lint rule, or decide whether a check can be automated | [lint.md](lint.md) |

## The decision tree

Before writing an Effect, answer **why does this code run?**

```
Because the user did something (click, submit, key, drag)?
  → event handler. Notify parents in the same handler.
Because a value can be computed from props, state or atoms?
  → compute it during render; React Compiler memoizes it. Only a slow value shared across components needs a derived atom.
Because an identity changed and local state must start over?
  → key={identity} on the subtree. Never a reset effect.
Because the app or window started?
  → initializeRendererWindow / renderer-root.tsx, or a pinned atom. Never useEffect(…, []).
Because remote data or a main-process event is needed?
  → an atom behind a feature store hook (effect-atoms.md). Never fetch in a component.
Because a DOM node this component renders must be focused, scrolled, measured or observed?
  → a React 19 callback ref (ref={fn}, optionally returning a cleanup). Not an Effect.
Because the component is on screen and must stay in sync with something outside React
(xterm, pdf.js, a third-party widget, a window event, a timer)?
  → useEffect, inside a named use-*.ts hook, with a cleanup that mirrors the setup.
```

Only the last branch is an Effect, and `.tsx` files may not contain one (`watchtower-effect/no-effect-in-component`).

## Non-negotiable rules

1. **Components consume feature store hooks.** A `.tsx` file never imports `@effect/atom-react`, atoms, the registry, `useRemote` or RPC clients. Those live in `.ts` hook modules (`use-*-store.ts`, `*-hooks.ts`, `hooks.ts`). Enforced by lint and `tests/lint-boundaries.test.ts`. See ADR 0036.
2. **Never mirror.** Do not copy an atom value, query result or prop into `useState` and keep it in sync with an Effect. Derive it in render or in a derived atom.
3. **Store ids, derive objects.** `selectedId` in state, `items.find(...)` in render.
4. **One status union, not parallel booleans.** `isLoading` + `error` + `data` admits impossible states. A read reaches a component as `Remote<V>` (`platform/lib/remote.ts`: `Loading | Ready | Failed`); render it with `<RemoteBoundary>` or match on `_tag`.
5. **Render is pure.** No `Date.now()`, `Math.random()`, `crypto.randomUUID()`, `ref.current`, global writes or mutation during render. StrictMode renders twice and will expose it.
6. **Never define a component inside a component**, and never call a component as a function.
7. **Dependencies are not chosen.** Never suppress `exhaustive-deps`. To drop a dependency, change the code: move it inside the Effect or to module scope, depend on a primitive, use an updater function, or read it through `useEffectEvent`.
8. **Use `useEffectEvent` instead of the latest-ref Effect** (`useEffect(() => { ref.current = fn })`) when an Effect must call the latest callback without re-subscribing.
9. **Every Effect cleans up** what it set up, and async Effects ignore stale results (`AbortController` or an `ignore` flag in the cleanup, never `mounted.current`).
10. **No timers in components.** Refresh is event-driven through store invalidation; if polling is unavoidable it lives in an atom (`Atom.withRefresh`, [effect-atoms.md](effect-atoms.md) P9), never in a `setInterval` effect. `setTimeout(…, 0)` or `requestAnimationFrame` to "wait for the render" hides an ordering bug.
11. **Keys are stable entity ids**, never indexes for lists that reorder, insert or delete, never random values.
12. **Fix the code, not the linter.** A react-hooks rule firing is a bug report. `eslint-disable` for a react-hooks rule is not acceptable; any other disable needs a written reason. The lint baseline is zero and every React rule is an error: a lint failure in your diff is yours.
13. **DOM-node work uses a callback ref, not an Effect.** Focus, scroll-into-view, measuring and observers go in `ref={fn}`; React 19 runs the function when the node attaches and runs the function it returns when the node detaches. Define it at module scope or with `useCallback` (an inline arrow re-attaches every render) and use a block body.
```tsx
// BAD: ref object + Effect
const row = useRef<HTMLLIElement>(null)
useEffect(() => { if (active) row.current?.scrollIntoView({ block: 'nearest' }) }, [active])
// GOOD: attached only while active, no deps array, no ref object
function scrollIntoNearestView(node: HTMLElement | null): void { node?.scrollIntoView({ block: 'nearest' }) }
<li ref={active ? scrollIntoNearestView : undefined} />
// observer: return the cleanup
const observeWidth = useCallback((node: HTMLElement) => {
  const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0))
  observer.observe(node)
  return () => observer.disconnect()
}, [])
```
Details and caveats: [effects.md](effects.md) "Focus, scroll, measure, observe".

## Legitimate Effects in this codebase

Keep an Effect when it is one of these, and put it in a named hook (`useTerminal`, `useResizeObserver`), not inline in a component:

- pinning an atom or query slot for the window (`pinWindowAtom`), done once inside the store hook;
- creating and disposing an imperative widget (xterm, pdf.js, `@pierre/trees`);
- a long-lived `ResizeObserver` / `IntersectionObserver` / `MutationObserver` that must follow props or outlive one node (otherwise a callback ref);
- `window` / `document` event listeners that have no React equivalent;
- selection and widget state after a commit that has no node to hang a callback ref on;
- a timer whose tick is the feature (a clock), seeded in the `useState` initializer.

Everything else is a candidate for the decision tree above.

## Before you finish

- [ ] No `useEffect` in a `.tsx` file (lint fails). If one is needed, it lives in a named `use-*.ts` hook, fits the list above, and has no `async`/`.then` inside (lint fails).
- [ ] Focus, scroll and observers use a callback ref before an Effect.
- [ ] No `useState` that duplicates something computable or something an atom owns.
- [ ] Loading and error states come from `Remote<V>` (or an `AsyncResult` inside a hook), not hand-made flags.
- [ ] Commands run in event handlers through mutation atoms; no `Effect.runPromise` in components.
- [ ] `pnpm exec eslint <touched files>` is clean (0 errors, no new warnings; the baseline is zero and there is no suppression file), and `pnpm typecheck` passes. `pnpm lint` is the whole-repo gate (`--concurrency 2`, content cache).
- [ ] If you corrected the same mistake twice, propose a lint rule for it ([lint.md](lint.md)).
