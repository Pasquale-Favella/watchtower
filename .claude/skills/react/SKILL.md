---
name: react
description: React 19.2 rules for the watchtower renderer — when an Effect is wrong and what replaces it, state structure, purity, Effect atoms as the data layer, React 19 APIs, and the lint rules that enforce them. Use when writing, reviewing or refactoring any React component or hook under src/renderer, when about to write useEffect, useState, useRef, useMemo or useCallback, or when a react-hooks lint rule fires.
---

# React in watchtower

The renderer is React 19.2 on top of Effect v4 atoms. Atoms own data, subscriptions and commands; React renders snapshots and handles interaction. Most bugs in this codebase come from crossing that line: copying atom values into `useState`, running logic in a `useEffect` that belongs in an event handler, or fetching in a component.

Read this file before touching any `.tsx` or `use-*.ts` file under `src/renderer`. Open the reference that matches the task:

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
  → compute it during render. Expensive (>~1ms measured)? useMemo, or a derived atom.
Because an identity changed and local state must start over?
  → key={identity} on the subtree. Never a reset effect.
Because the app or window started?
  → initializeRendererWindow / renderer-root.tsx, or a pinned atom. Never useEffect(…, []).
Because remote data or a main-process event is needed?
  → an atom behind a feature store hook (effect-atoms.md). Never fetch in a component.
Because the component is on screen and must stay in sync with something outside React
(DOM API, xterm, pdf.js, ResizeObserver, a third-party widget, a window event)?
  → useEffect, inside a named hook, with a cleanup that mirrors the setup.
```

Only the last branch is an Effect.

## Non-negotiable rules

1. **Components consume feature store hooks.** A `.tsx` file never imports `@effect/atom-react`, atoms, the registry, `useRemoteQuery` or RPC clients. Those live in `.ts` hook modules (`use-*-store.ts`, `*-hooks.ts`). Enforced by lint and `tests/lint-boundaries.test.ts`. See ADR 0036.
2. **Never mirror.** Do not copy an atom value, query result or prop into `useState` and keep it in sync with an Effect. Derive it in render or in a derived atom.
3. **Store ids, derive objects.** `selectedId` in state, `items.find(...)` in render.
4. **One status union, not parallel booleans.** `isLoading` + `error` + `data` admits impossible states. Match on `AsyncResult` / `QuerySnapshot` instead.
5. **Render is pure.** No `Date.now()`, `Math.random()`, `crypto.randomUUID()`, `ref.current`, global writes or mutation during render. StrictMode renders twice and will expose it.
6. **Never define a component inside a component**, and never call a component as a function.
7. **Dependencies are not chosen.** Never suppress `exhaustive-deps`. To drop a dependency, change the code: move it inside the Effect or to module scope, depend on a primitive, use an updater function, or read it through `useEffectEvent`.
8. **Use `useEffectEvent` instead of the latest-ref Effect** (`useEffect(() => { ref.current = fn })`) when an Effect must call the latest callback without re-subscribing.
9. **Every Effect cleans up** what it set up, and async Effects ignore stale results (`AbortController` or an `ignore` flag in the cleanup, never `mounted.current`).
10. **No timers in components.** Refresh is event-driven through store invalidation; if polling is unavoidable it lives in an atom (`Atom.withRefresh`, [effect-atoms.md](effect-atoms.md) P9), never in a `setInterval` effect. `setTimeout(…, 0)` or `requestAnimationFrame` to "wait for the render" hides an ordering bug.
11. **Keys are stable entity ids**, never indexes for lists that reorder, insert or delete, never random values.
12. **Fix the code, not the linter.** A react-hooks rule firing is a bug report. `eslint-disable` for a react-hooks rule is not acceptable; any other disable needs a written reason.

## Legitimate Effects in this codebase

Keep an Effect when it is one of these, and put it in a named hook (`useTerminal`, `useResizeObserver`), not inline in a component:

- pinning an atom or query slot for the window (`pinWindowAtom`), done once inside the store hook;
- creating and disposing an imperative widget (xterm, pdf.js, `@pierre/trees`);
- `ResizeObserver` / `IntersectionObserver` / `MutationObserver`;
- `window` / `document` event listeners that have no React equivalent;
- focus, scroll and selection after a commit;
- a timer whose tick is the feature (a clock), seeded in the `useState` initializer.

Everything else is a candidate for the decision tree above.

## Before you finish

- [ ] No new `useEffect` in a `.tsx` file. If one is needed, it lives in a named hook and fits the list above.
- [ ] No `useState` that duplicates something computable or something an atom owns.
- [ ] Loading and error states come from `AsyncResult` / `QuerySnapshot`, not hand-made flags.
- [ ] Commands run in event handlers through mutation atoms; no `Effect.runPromise` in components.
- [ ] `npm run lint` adds no new warnings in the files you touched, and `npm run typecheck:web` passes.
- [ ] If you corrected the same mistake twice, propose a lint rule for it ([lint.md](lint.md)).
