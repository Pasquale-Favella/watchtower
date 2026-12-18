# Lint: what is enforced, what to do when it fires, what to add

Read this when an ESLint rule fires in `apps/desktop/src/renderer`, before you reach for `eslint-disable`, when reviewing renderer code, or when proposing a config change.
Covers: the principle behind the gate (0), every renderer rule in force today (1), the protocol when one fires (2), gaps you must check by hand (3), and how to change the gate: adding a rule with a suppression baseline, merging rule options, what was rejected (4).
Checked on 2026-11-27 against `eslint.config.mjs`, ESLint 9.39.5, typescript-eslint 8.70.0, eslint-plugin-react-hooks 7.1.1.

## 0. Principle: encode repeated corrections as checks

**Make a repeated correction a deterministic check, not another line of prose.**
If you correct the same mistake twice, the fix is a lint rule, a type, a test or a script. Order of strength: a design that makes the wrong thing impossible, then deterministic checks (lint, types, tests), then text rules (AGENTS.md, this skill), then human review. Agents copy what the tree already does, so an unenforced anti-pattern spreads.
**Why:** prose is the weakest layer; the effects that used to sit in components were what the next agent imitated until `no-effect-in-component` banned them.

**Stop the bleeding, then clean up. Never `warn`.**
Turn a rule on at `error` for new code first (a suppression baseline records the old sites, 4.1), then remove old sites in their own diffs and delete the baseline. Do not downgrade a rule to `warn` to keep the gate green: warnings never fail `pnpm lint` and they pile up.
**Why:** the renderer reached a zero baseline this way (`set-state-in-effect` was a warn with 12 live sites and nothing stopped a 13th); `eslint-suppressions.json` no longer exists.

## 1. What is enforced today (renderer)

`pnpm lint` = `eslint . --concurrency 2 --cache --cache-location node_modules/.cache/eslint/ --cache-strategy content` (`pnpm lint:fix` adds `--fix`). The content cache skips files whose text and config are unchanged; `--concurrency 2` caps workers because the type-aware renderer block loads `tsconfig.web.json`. Do not lift either flag. For a quick check: `pnpm exec eslint <changed files>`.
Baseline is **zero**: no suppression file, no `eslint-disable` for a react-hooks rule. `apps/desktop/src/renderer` has 0 errors; the only warnings left are the scaffold set that is still warn-first (98 `simple-import-sort/imports`, 12 `simple-import-sort/exports`, 20 `react-refresh/only-export-components`, 13 non-null assertions, 7 unused vars, 3 control regexes), plus the preset's `incompatible-library` and `unsupported-syntax`, which have no hits. Every React-correctness rule below is `error`. `tseslint.configs.strict` is not type-aware; the renderer block adds the type-aware rules (1.4).

### 1.1 react-hooks 7.1.1 `flat['recommended-latest']` plus three opt-ins (files `apps/desktop/src/renderer/**/*.{ts,tsx}`)

React Compiler is on for the renderer build (react-19.md). A hit from a compiler-derived rule means the compiler skips that function; treat it as a real Rules-of-React bug. The reverse does not hold: the compiler also skips functions for syntax it does not support yet (`try`/`finally`, `throw` or conditionals inside `try`, `??=`), which lint does not report (section 3).

| Rule | Sev | Catches | Fix |
|---|---|---|---|
| `rules-of-hooks` | error | hook in a condition, loop, after early return, in a callback, async fn or class; `use()` in try/catch | call unconditionally at top level; move the condition inside the hook |
| `exhaustive-deps` | error | reactive value read in an effect/memo/callback but missing from deps (stale closure); unstable function deps | list it; move the object/function inside the effect; `useEffectEvent` for non-reactive reads; never edit the array to silence it |
| `static-components` | error | component declared inside a component or picked dynamically | hoist to module level, pass data as props |
| `use-memo`, `void-use-memo` | error | `useMemo` callback with no return, result unused, or used for side effects | return a value; side effects go to handlers or effects |
| `preserve-manual-memoization` | error | manual `useMemo`/`useCallback` with deps the compiler cannot preserve | complete the deps or delete the memo |
| `immutability` | error | mutating props, state, hook results (`items.push`, `.sort()`, `obj.x =`) | copy: spread, `toSorted()`, functional updater |
| `globals` | error | writing module variables or `window.*` during render | state, context, or write inside an effect |
| `refs` | error | reading/writing `ref.current` during render (anything named `*Ref` counts) | read in effects/handlers/callback refs; state for rendered values; `useEffectEvent` instead of latest-ref-in-render |
| `set-state-in-effect` | error | synchronous `setState` in an effect body | derive in render, `key` reset, store hook / atom, `useSyncExternalStore` (effects.md) |
| `set-state-in-render` | error | unconditional `setState` during render | derive; guarded prev-value pattern only |
| `no-deriving-state-in-effects` | error (opt-in) | `useEffect(() => setFull(first + ' ' + last), [first, last])` | compute in render |
| `capitalized-calls` | error (opt-in) | a component called as a function (`{Foo()}`) | render `<Foo />` |
| `error-boundaries` | error | try/catch around JSX or `use()` | `<ErrorBoundary>` / `<Suspense>` |
| `purity` | error | `Date.now()`, `Math.random()`, `new Date()`, `crypto.randomUUID()`, `performance.now()` in render | lazy `useState(() => ...)`, `useId`, `useSyncExternalStore` clock |
| `incompatible-library`, `unsupported-syntax` | warn (preset) | APIs with interior mutability the compiler cannot memoize; `eval`, `with` | use the library's reactive API; remove |
| `config`, `gating` | error | invalid compiler options in a source-level config | the compiler options live in `electron.vite.config.ts`, which ESLint ignores, so these rules do not see them; check option changes with a build |

`component-hook-factories` is deprecated and in no preset; `static-components` covers it.

### 1.2 eslint-plugin-react-you-might-not-need-an-effect 1.3.3 (all nine rules forced to `error`)

`no-derived-state`, `no-chain-state-updates`, `no-event-handler`, `no-adjust-state-on-prop-change`, `no-reset-all-state-on-prop-change`, `no-pass-live-state-to-parent`, `no-pass-data-to-parent`, `no-external-store-subscription`, `no-initialize-state`. Each message links the react.dev section; the fixes are effects.md Part 1. It treats store-hook return values like props, so a hook value copied into state is flagged. `no-event-handler` is the one that can misfire when the value is delivered by an external source with no event to hang the work on: that is the case for a one-line disable with the reason, never a reshaped effect.

### 1.3 Custom rules (`watchtower-effect/*`, local plugin `scripts/lint/effect-rules.mjs`)

| Rule | Scope | Catches | Fix |
|---|---|---|---|
| `no-effect-in-component` | `apps/desktop/src/renderer/**/*.tsx` | `useEffect` / `useLayoutEffect` / `useInsertionEffect`, bare or `React.*` | derive, handle in the event, `key`, a callback ref (effects.md), or a named `use-*.ts` hook |
| `no-async-effect` | `apps/desktop/src/renderer/**/*.{ts,tsx}` | any `async` function or `.then(...)` anywhere inside an effect callback | query atom / `RpcQuerySlot` read with `useRemote`; or call a module-level function that starts the work and returns its cancel function (`usePdfDocument` in `file-previews/use-pdf-preview.ts`) |
| `no-run-outside-composition-root` | `src/**` | static `Effect.run*` outside the roots in `EFFECT_COMPOSITION_ROOTS` (ADR 0032) | return the Effect; let its owner run it |
| `no-bare-throw-in-sync` | `src/**` | a throw inside `Effect.sync` (becomes a defect) | `Effect.try` |

They are separate rule ids on purpose: suppressions count per file and rule id (4.1), so a ban folded into `no-restricted-syntax` would share a budget with the import bans.

### 1.4 Other renderer rules

- `@eslint-react`, cherry-picked (its presets would double-report against react-hooks), all `error`: `no-missing-key`, `jsx-no-key-after-spread`, `no-array-index-key`, `no-nested-lazy-component-declarations`, `no-unstable-context-value`, `no-unstable-default-props`, `web-api-no-leaked-{event-listener,interval,timeout,resize-observer}`, `dom-no-missing-button-type`, `dom-no-unsafe-target-blank`.
- Type-aware (parser project `tsconfig.web.json`; `__boundary-probe.*` excluded), all `error`: `@typescript-eslint/no-floating-promises`, `no-misused-promises`, `switch-exhaustiveness-check`, `@eslint-react/no-leaked-conditional-rendering` (`{count && <X/>}`). `no-floating-promises` keeps `ignoreVoid: true`, so `void load()` passes.
- `no-restricted-imports` (error): `electron` and every Node builtin, bare and `node:`-prefixed (ADR 0005). Reach main through `window.api` / the RPC hooks.
- `no-restricted-syntax` (error), from `RENDERER_SYNTAX_BANS`: `forwardRef`; `React.FC` / `FunctionComponent`; `Atom.make|family|fn|readable|writable|map|keepAlive|runtime` inside a component or `use*` function; `AtomRegistry.make` outside `platform/renderer-runtime.ts`; `<X.Provider>` (exempt: vendored `components/ui/**`, which keep upstream shape).
- `react-refresh/only-export-components` and `simple-import-sort/*` are the warn-first scaffold set: run `pnpm lint:fix` on files you touch.
- Repo-wide on `src/**`: `import-x/no-restricted-paths` process zones; `effect/no-import-from-barrel-package` (import `effect/Option`, never `effect`).
- Disable discipline (`src/**`): `@eslint-community/eslint-comments` `require-description`, `no-unlimited-disable`, `no-restricted-disable` for `react-hooks/*`; `reportUnusedDisableDirectives: 'error'` so stale directives fail.

### 1.5 Component boundary (files `apps/desktop/src/renderer/**/*.tsx` except `app/renderer-root.tsx`)

- `import-x/no-restricted-paths`: a `.tsx` may not import `**/atoms.ts`, `**/*-atoms.ts`, `platform/atoms/**`, `platform/renderer-runtime.ts`, `platform/hooks/use-remote-query.ts`, `platform/lib/application-rpc.ts`, `platform/lib/atom-rpc.ts`.
- `no-restricted-syntax` (`COMPONENT_SYNTAX_BANS`): the renderer bans plus no import of `@effect/atom-react` or `effect/reactivity/*`.
- Fix: import the feature store hook (`use-*-store.ts`, `hooks.ts`) that returns values and commands; atom plumbing lives in that `.ts` hook (ADR 0036).
- Pinned by `tests/lint-boundaries.test.ts` (describe "process boundaries"): store hooks over atoms; React 18 APIs and render-time atoms; effects out of components and async out of effects; `<Ctx.Provider>`; react-hooks disables. Any change to a ban needs its probe there, and every new ban needs a new probe.
- Renderer layering (`renderer-boundaries/no-restricted-paths`, all of `apps/desktop/src/renderer/**`, error): `components/` and `platform/` import neither `features/`, `app/` nor `orb/`; features import neither window root (`app/`, `orb/`); a feature imports another feature, and `orb/` imports a feature, only through that feature's `public.ts` (data, hooks) or `public-ui.ts` (components; kept apart so a hook import never pulls a feature's UI into another chunk). Feature folders are read from the tree, so a new feature is covered automatically. Pinned by the "layers the renderer" probe.

## 2. When a rule fires

**Fix the code, not the config.** Read the message and its react.dev link, apply the fix from the tables above or from effects.md / state-and-purity.md / effect-atoms.md. Do not change severities, globs or ignores to make your diff pass.
**Why:** a disabled rule teaches the next agent the pattern is allowed.

**Never disable a react-hooks rule.** No `eslint-disable` for `react-hooks/*`, including "run once" `exhaustive-deps`. Restructure: functional updater, move the value inside the effect, `useEffectEvent`, module-level or atom-level init.
**Why:** a suppressed `exhaustive-deps` is a stale closure waiting for the next prop change; a suppressed compiler rule hides every other finding in that function.

```tsx
// BAD
useEffect(() => { void probe(connectionId) }, []) // eslint-disable-line react-hooks/exhaustive-deps
// GOOD: the dependency is real. If probing is a command, it belongs in the handler or an atom.
useEffect(() => { void probe(connectionId) }, [connectionId])
```

**Other rules: disable one line, with a `--` reason.** `// eslint-disable-next-line <rule> -- <why>`; never file-wide, never rule-less. Enforced: `require-description`, `no-unlimited-disable`, `no-restricted-disable`. Check the count with `rg eslint-disable apps/desktop/src/renderer`; `app/router.tsx` (`react-refresh/only-export-components`, a route-only component) is the model.
**Why:** a reasonless disable cannot be reviewed and outlives its reason.

**Warnings count, and the baseline is zero.** There is no suppression file to hide in: any error is yours. Run `pnpm exec eslint <changed files>` and add no new warnings to files you touch.

**Config changes are separate, reviewed changes.** If a rule is wrong for the codebase, report it with the hit list; do not edit `eslint.config.mjs` inside a feature diff.

## 3. Gaps: check these by hand

Not caught by the config. Check each on every renderer diff.

1. **Event logic driven by state transitions.** `useEffect(() => { if (status === 'done') refresh() }, [status])` can pass every rule (`no-event-handler` only sees some shapes). Move it to the handler or the stream/atom that produced the change.
2. **Latest-ref effects.** `useEffect(() => { ref.current = fn })` passes (`refs` bans it only in render). Prefer `useEffectEvent` when the callback is only called from effects (effects.md).
3. **Effects that exist for no external system.** None are in `.tsx` any more, but about 170 `useEffect`/`useLayoutEffect` calls live in `use-*.ts` hooks. For each new one ask: which external system does it sync with? If none, it is derived state, an event handler, a `key` reset or `useSyncExternalStore`. For focus, scroll and observers the answer is usually a callback ref (effects.md).
4. **Mirroring atoms into `useState`.** The you-might-not-need-an-effect rules catch most copies; a `useState` seeded from a hook value and synced by a handler is still a second source of truth (ADR 0036).
5. **`void` hides rejections.** `no-floating-promises` allows `void p`; handle the error or run through the atom runtime.
6. **Leaks the leak rules do not cover.** `IntersectionObserver`, `MutationObserver`, `requestAnimationFrame` and IPC subscriptions have no leak rule, and neither does a callback ref that registers something without returning its cleanup.
7. **Timer workarounds.** `setTimeout(fn, 0)` / `requestAnimationFrame` to "wait for the render" is a symptom of an imperative/declarative clash; fix the ordering instead (a callback ref runs when the node attaches).
8. **Suspending on store values.** Store updates cannot be Transitions; `use`/`lazy` over atom data is not linted.

9. **Functions the compiler skips.** Unsupported syntax makes the compiler leave a whole component or hook uncompiled with no lint hit. On a hot component, list skips with the compiler `logger` and fix them (react-19.md, "Write code the compiler can compile").

Not a gap: an effect callback that returns a non-function (`useEffect(() => el.scrollTop = 5)`, `useEffect(async () => ...)`) is a type error (`TS2322`) as well as a `no-async-effect` hit.

## 4. Changing the gate

### 4.1 Add a rule: error first, baseline, prune

Ratchet with bulk suppressions (ESLint 9.24+). Suppressions apply only to `error`-level rules and count violations per file and rule id: a file at its baseline count reports nothing, a file above it reports all of them.

```sh
# 1. add the rule to eslint.config.mjs at 'error' (never 'warn')
# 2. record the existing hits; writes eslint-suppressions.json
pnpm exec eslint . --suppress-rule <rule-id>
# 3. commit the file and add '/eslint-suppressions.json' to .prettierignore (ESLint rewrites it)
# 4. remove the old sites in their own diffs, then drop their entries
pnpm exec eslint . --prune-suppressions
# 5. at zero hits delete eslint-suppressions.json and its .prettierignore entry
```
New hits fail at once; the old ones become a tracked list instead of lines in a warning wall. Give every new ban its own rule id (a rule in `scripts/lint/effect-rules.mjs`, like `no-effect-in-component`): rules that share an id (`no-restricted-syntax`) share one count, so a file that fixes one site and adds another stays at its count and the new one passes.
Promoting a scaffold warn (`react-refresh/only-export-components`, `simple-import-sort/*`, the non-null / unused-var / control-regex set) is the same protocol, preferably with its cleanup diff.

### 4.2 Flat config does not merge rule options. Build arrays from shared constants.

**WARNING:** when two blocks match a file and both set `no-restricted-syntax` (or `no-restricted-imports`), the later block's array replaces the earlier one. A new block setting either rule for `apps/desktop/src/renderer/**/*.tsx` silently deletes the atom-import bans, and only `tests/lint-boundaries.test.ts` would notice.
Add a ban as a constant (`BAN_*`) in `eslint.config.mjs` and append it to `RENDERER_SYNTAX_BANS` (all renderer files) or `COMPONENT_SYNTAX_BANS` (`.tsx` only, which spreads the first). Exemptions filter the array: `components/ui/**` drops `BAN_CONTEXT_PROVIDER`, `platform/renderer-runtime.ts` drops `BAN_REGISTRY_MAKE`; `renderer-root.tsx` is excluded from the component block and keeps its `@effect/atom-react` import. Add a probe to `tests/lint-boundaries.test.ts` for every ban: the BAD form fails, the GOOD form passes.
**Do not use `no-restricted-imports` for an effect ban.** `{ name: 'react', importNames: ['useEffect'] }` misses `React.useEffect` and forces the `.tsx` block to restate the electron/Node ban it would otherwise replace; that is why `no-effect-in-component` is a plugin rule.

### 4.3 Looked at and not adopted

- `react-hooks/memo-dependencies`: reports deps read inside `try` blocks or nested callbacks as unnecessary (all hits were real dependencies), contradicting `exhaustive-deps`.
- `exhaustive-effect-dependencies`, `memoized-effect-dependencies`: did not fire on missing, extra or unstable-object deps in fixtures; `exhaustive-deps` covers it. `rule-suppression`: did not fire on a react-hooks disable; `no-restricted-disable` does.
- `hooks`, `invariant`, `todo`, `syntax`, `fbt`: internal or Flow/fbt.
- `@eslint-react` presets (double-report against react-hooks), `eslint-plugin-react` (legacy), `eslint-plugin-react-hooks-extra` (merged into `@eslint-react`), `eslint-plugin-react-compiler` (folded into react-hooks).
- `@typescript-eslint/strict-boolean-expressions`: noisy, and its default `allowNumber` misses `{count && <X/>}`; `no-leaked-conditional-rendering` covers it.
- A ban on effects inside `use-*.ts` hooks: too many legitimate sites (observers, xterm, listeners). The check there is the question in section 3.3.

## Sources

- https://react.dev/learn/you-might-not-need-an-effect
- https://react.dev/learn/removing-effect-dependencies
- https://react.dev/reference/eslint-plugin-react-hooks
- https://react.dev/reference/react/useEffectEvent
- https://eslint.org/docs/latest/use/suppressions
- https://eslint.org/docs/latest/use/configure/configuration-files
- https://typescript-eslint.io/getting-started/typed-linting
- https://github.com/nickjvandyke/eslint-react-you-might-not-need-an-effect
- https://eslint-react.xyz/docs/rules/overview
- `eslint.config.mjs`, `tests/lint-boundaries.test.ts`, `scripts/lint/effect-rules.mjs`, `node_modules/eslint-plugin-react-hooks` (7.1.1)
- ADR 0005 (`docs/adr/0005-sandboxed-renderer-ipc-tripwire.md`), ADR 0032 (`docs/adr/0032-effect-first-backend-architecture.md`), ADR 0036 (`docs/adr/0036-effect-renderer-composition.md`)
- Siblings: SKILL.md, effects.md, state-and-purity.md, effect-atoms.md, react-19.md
