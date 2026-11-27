# Lint: what is enforced, what to do when it fires, what to add

Read this when an ESLint rule fires in `src/renderer`, before you reach for `eslint-disable`, when reviewing renderer code, or when proposing a config change.
Covers: the principle behind the gate (0), every renderer rule in force today (1), the agent protocol when one fires (2), gaps you must check by hand (3), and a hardening plan with paste-ready flat-config snippets, each validated on fixtures and counted against the current tree (4).
Checked on 2026-11-26 against `eslint.config.mjs`, ESLint 9.39.5, typescript-eslint 8.70.0, eslint-plugin-react-hooks 7.1.1.

## 0. Principle: encode repeated corrections as checks

**Make a repeated correction a deterministic check, not another line of prose.**
If you correct the same mistake twice, the fix is a lint rule, a type, a test or a script. Order of strength: a design that makes the wrong thing impossible, then deterministic checks (lint, types, tests), then text rules (AGENTS.md, this skill), then human review. Agents copy what the tree already does, so an unenforced anti-pattern spreads.
**Why:** prose is the weakest layer; the 106 `useEffect` calls in `.tsx` files are what the next agent imitates.

**Stop the bleeding, then clean up.**
Turn a rule on at `error` for new code first (bulk suppressions baseline the old sites), then remove old sites in their own diffs. Do not downgrade a whole rule to `warn` to keep the gate green: warnings never fail `npm run lint` and they pile up.
**Why:** `set-state-in-effect` at warn has 12 live sites and nothing stops a 13th.

## 1. What is enforced today (renderer)

`npm run lint` = `eslint .` (flat config). `tseslint.configs.strict` is NOT type-aware. Current `src/renderer` result: 0 errors, 176 warnings (110 `simple-import-sort/imports`, 20 `react-refresh/only-export-components`, 13 non-null assertions, 12 `set-state-in-effect`, 12 `simple-import-sort/exports`, 3 `exhaustive-deps`, 3 unused vars, 3 control regexes). Every compiler-derived rule has 0 hits, so any new hit fails the gate.

### 1.1 react-hooks 7.1.1 `flat.recommended` (eslint.config.mjs:189, files `src/renderer/**/*.{ts,tsx}`)

The compiler-derived rules run without React Compiler installed (it is not). A hit means the compiler would skip that function; treat it as a real Rules-of-React bug.

| Rule | Sev | Catches | Fix |
|---|---|---|---|
| `rules-of-hooks` | error | hook in a condition, loop, after early return, in a callback, async fn or class; `use()` in try/catch | call unconditionally at top level; move the condition inside the hook |
| `exhaustive-deps` | warn | reactive value read in an effect/memo/callback but missing from deps (stale closure); unstable function deps | list it; move the object/function inside the effect; `useEffectEvent` for non-reactive reads; never edit the array to silence it |
| `static-components` | error | component declared inside a component or picked dynamically | hoist to module level, pass data as props |
| `use-memo` | error | `useMemo` callback with no return, or used for side effects | return a value; side effects go to handlers or effects |
| `preserve-manual-memoization` | error | manual `useMemo`/`useCallback` with deps the compiler cannot preserve | complete the deps or delete the memo |
| `immutability` | error | mutating props, state, hook results (`items.push`, `.sort()`, `obj.x =`) | copy: spread, `toSorted()`, functional updater |
| `globals` | error | writing module variables or `window.*` during render | state, context, or write inside an effect |
| `refs` | error | reading/writing `ref.current` during render (anything named `*Ref` counts) | read in effects/handlers; state for rendered values; `useEffectEvent` instead of latest-ref-in-render |
| `set-state-in-effect` | **warn (repo override)** | synchronous `setState` in an effect body | derive in render, `key` reset, store hook / atom (effects.md) |
| `set-state-in-render` | error | unconditional `setState` during render | derive; guarded prev-value pattern only |
| `error-boundaries` | error | try/catch around JSX or `use()` | `<ErrorBoundary>` / `<Suspense>` |
| `purity` | error | `Date.now()`, `Math.random()`, `new Date()`, `crypto.randomUUID()`, `performance.now()` in render | lazy `useState(() => ...)`, `useId`, or a clock atom |
| `incompatible-library` | warn | APIs with interior mutability the compiler cannot memoize | use the library's reactive API, or accept the skip |
| `unsupported-syntax` | warn | `eval`, `with` | remove |
| `config`, `gating` | error | invalid compiler options | relevant only once the compiler is configured |

`component-hook-factories` is still listed on react.dev but is deprecated ("removed in 7.1.0") and in no preset; `static-components` covers it. `flat['recommended-latest']` adds only `void-use-memo`.

**The set-state-in-effect override is stale.** The comment at eslint.config.mjs:191-193 says "`void load()` fetch-on-mount is the codebase idiom". None of the 12 warnings is a fetch-on-mount: query results copied into state (WorkspaceConversation.tsx:261, 293, 316, 478; WorkspaceProjects.tsx:119, 125, 183, 188; WorkspaceChatColumn.tsx:113), a timer seed (timeline/use-elapsed.ts:10), `matchMedia` (shared/hooks/use-mobile.ts:14), a layout restore (timeline/TimelineScroller.tsx:146). Do not cite the comment as permission. Fix patterns: effects.md, effect-atoms.md.

The 3 `exhaustive-deps` warnings: file-previews/PdfPreview.tsx:75 and file-previews/use-document-preview.ts:43 (`ref.current` read in cleanup: copy it to a local at effect start); terminal/use-terminal-tabs.ts:53 (`create` rebuilt every render feeds an effect: move it inside or stabilise it).

### 1.2 Other renderer rules (eslint.config.mjs:182-218)

- `no-restricted-imports` (error): `electron` and every Node builtin, bare and `node:`-prefixed (ADR 0005). Reach main through `window.api` / the RPC hooks.
- `react-refresh/only-export-components` (warn): a `.tsx` module exports only components, or HMR does a full reload.
- `simple-import-sort/*` (warn, scaffold set #136): run `npm run lint:fix` on files you touch.
- Repo-wide on `src/**`: `import-x/no-restricted-paths` process zones; `effect/no-import-from-barrel-package` (import `effect/Option`, never `effect`); `watchtower-effect/no-run-outside-composition-root` (warn, local plugin `scripts/lint/effect-rules.mjs`, ADR 0032).

### 1.3 Component boundary (eslint.config.mjs:220-258, files `src/renderer/**/*.tsx` except `app/renderer-root.tsx`)

- `import-x/no-restricted-paths`: a `.tsx` may not import `**/atoms.ts`, `**/*-atoms.ts`, `stores/atoms/**`, `app/renderer-runtime.ts`, `stores/hooks/use-remote-query.ts`, `shared/lib/application-rpc.ts`, `shared/lib/atom-rpc.ts`.
- `no-restricted-syntax`: a `.tsx` may not import `@effect/atom-react` or `effect/reactivity/*`.
- Fix: import the feature store hook (`use-*-store.ts`, `hooks.ts`) that returns values and commands; atom plumbing lives in that `.ts` hook (ADR 0036).
- Pinned by tests/lint-boundaries.test.ts:126 ("requires renderer components to consume store hooks instead of atoms and query plumbing"), which lints virtual probe files through the real config. Any change to either rule must keep that test green; add a probe for every new ban.

## 2. When a rule fires

**Fix the code, not the config.** Read the message and its react.dev link, apply the fix from the table above or from effects.md / state-and-purity.md / effect-atoms.md. Do not change severities, globs or ignores to make your diff pass.
**Why:** a disabled rule teaches the next agent the pattern is allowed.

**Never disable a react-hooks rule.** No `eslint-disable` for `react-hooks/*`, including "run once" `exhaustive-deps`. Restructure: functional updater, move the value inside the effect, `useEffectEvent`, module-level or atom-level init.
**Why:** a suppressed `exhaustive-deps` is a stale closure waiting for the next prop change; a suppressed compiler rule hides every other finding in that function.

```tsx
// BAD
useEffect(() => { void probe(connectionId) }, []) // eslint-disable-line react-hooks/exhaustive-deps
// GOOD: the dependency is real. If probing is a command, it belongs in the handler or an atom.
useEffect(() => { void probe(connectionId) }, [connectionId])
```

**Other rules: disable one line, with a `--` reason.** `// eslint-disable-next-line <rule> -- <why>`; never file-wide, never rule-less. The renderer has exactly one today, app/router.tsx:68, and it is the model.
**Why:** a reasonless disable cannot be reviewed and outlives its reason.

**Warnings count.** "0 errors" is not clean. Run `npx eslint <changed files>` and add no new warnings to files you touch.

**Config changes are separate, reviewed changes.** If a rule is wrong for the codebase, report it with the hit list; do not edit `eslint.config.mjs` inside a feature diff.

Lint: none enforces this section yet; see 4.6.

## 3. Gaps: check these by hand

The current config catches none of these. Check each on every renderer diff.

1. **Async setState in effects.** `set-state-in-effect` sees only synchronous calls; `fetch().then(setX)` and setState after `await` pass. 18 effects contain `.then` or an async callback today (e.g. WorkspaceComposer.tsx:198, PdfPreview.tsx:47, use-pull-requests.ts:41). Remote reads go through `useRemoteQuery` / query atoms (effect-atoms.md).
2. **Effects in components at all.** 106 `useEffect`/`useLayoutEffect` calls sit in `.tsx` files, 97 in `.ts` hooks. For each new one ask: which external system does it sync with? If none, it is derived state, an event handler or a `key` reset (effects.md).
3. **Event logic driven by state transitions.** `useEffect(() => { if (status === 'done') refresh() }, [status])` passes every rule. Move it to the handler or the stream/atom that produced the change.
4. **Notifying parents from an effect.** `useEffect(() => onOpenChange?.(open), [open, onOpenChange])` (timeline/DelegationRow.tsx:114) passes. Call the callback in the handler that changes `open`.
5. **Latest-ref effects.** `useEffect(() => { ref.current = fn })` passes (`refs` bans it only in render). Prefer `useEffectEvent` when the callback is only called from effects (effects.md).
6. **Mirroring atoms into `useState`.** No rule sees through store hooks; `useState` seeded from a hook value and synced in an effect is a second source of truth (ADR 0036).
7. **Atoms created in hooks.** `useMemo(() => Atom.readable(...), [...])` passes (sidebar/use-sidebar-models.ts:12). Atoms are module-level; per-key atoms use `Atom.family`.
8. **Floating promises and async handlers.** No type-aware lint: `onClick={async () => ...}` with an unhandled rejection passes. `void` hides rejections; handle the error or run through the atom runtime.
9. **Leaked listeners, timers, observers.** Missing cleanup is not linted. Every `addEventListener`, `setInterval`, `setTimeout`, `*Observer` created in an effect is torn down in its cleanup.
10. **Index keys and `{count && <X/>}`.** Neither is linted. Use stable ids; render conditions from booleans.
11. **Exhaustive matching.** No `switch-exhaustiveness-check`; use `AsyncResult.match` / builder `.exhaustive()` or a `never` default arm.
12. **Timer workarounds.** `setTimeout(fn, 0)` / `requestAnimationFrame` to "wait for the render" is a symptom of an imperative/declarative clash; fix the ordering instead.

Not a gap: an effect callback that returns a non-function (`useEffect(() => el.scrollTop = 5)`, `useEffect(async () => ...)`) is already a type error (`TS2322: Type 'number' is not assignable to type 'void | Destructor'`), verified with the repo's TypeScript and `@types/react`.

## 4. Hardening plan

**adopt** = do it; **try** = run it, read the hits, then decide; **skip** = do not.
Ratchet with bulk suppressions (ESLint 9.24+, present in 9.39.5): set the rule to `error`, run `npx eslint . --suppress-rule <rule>` to write `eslint-suppressions.json` (commit it), run `npx eslint . --prune-suppressions` as sites get fixed. Suppressions apply only to `error`-level rules and count violations per file and rule id: a file at its baseline count reports nothing, a file above it reports all of them.

### 4.1 Promote `set-state-in-effect` and `exhaustive-deps` to error. Adopt.

Delete the override and its stale comment; add one line. The 12 + 3 current sites go into the suppressions file.

```js
// eslint.config.mjs, renderer block
rules: {
  ...reactHooks.configs.flat.recommended.rules,
  'react-hooks/exhaustive-deps': 'error',
  // no set-state-in-effect override: the preset's 'error' applies
  ...
}
```
```sh
npx eslint . --suppress-rule react-hooks/set-state-in-effect --suppress-rule react-hooks/exhaustive-deps
```
Why: new sites fail at once; the existing 15 become a tracked list instead of lines in a 176-warning wall.

### 4.2 Off-by-default react-hooks rules. Mixed.

Ids verified in node_modules/eslint-plugin-react-hooks (7.1.1). Each was run on fixtures and on `src/renderer`.

| Rule | Verdict | Result |
|---|---|---|
| `no-deriving-state-in-effects` | **adopt** (error) | fires on `useEffect(() => { setFull(first + ' ' + last) }, [first, last])`; 0 hits in the tree |
| `void-use-memo` | **adopt** (switch to `flat['recommended-latest']`) | 0 hits |
| `capitalized-calls` | **adopt** | fires on `{Foo()}` (component called as a function); 0 hits |
| `memo-dependencies` | **try** | flags extra memo deps; 2 hits: delegation/hooks.ts:160, workspace/hooks.ts:200 |
| `exhaustive-effect-dependencies`, `memoized-effect-dependencies` | **skip** | did not fire on missing, extra or unstable-object deps in fixtures; `exhaustive-deps` covers the need |
| `rule-suppression` | **skip** | did not fire on `eslint-disable-next-line react-hooks/exhaustive-deps` in fixtures; use 4.6 |
| `hooks`, `invariant`, `todo`, `syntax`, `fbt`, `component-hook-factories` | **skip** | internal, Flow/fbt, duplicate or removed |

```js
rules: {
  ...reactHooks.configs.flat['recommended-latest'].rules,
  'react-hooks/exhaustive-deps': 'error',
  'react-hooks/no-deriving-state-in-effects': 'error',
  'react-hooks/capitalized-calls': 'error',
  ...
}
```

### 4.3 eslint-plugin-react-you-might-not-need-an-effect. Adopt as warn, promote per rule.

Not installed (v1.3.3, peer ESLint >= 8.40). Rules: `no-derived-state`, `no-chain-state-updates`, `no-event-handler`, `no-adjust-state-on-prop-change`, `no-reset-all-state-on-prop-change`, `no-pass-live-state-to-parent`, `no-pass-data-to-parent`, `no-external-store-subscription`, `no-initialize-state`. Covers gaps 3, 4 and part of 1; treats hook return values like props, so store-hook values copied into state are flagged; every message links the react.dev section.

```js
import reactYouMightNotNeedAnEffect from 'eslint-plugin-react-you-might-not-need-an-effect'
// after the renderer block
{ files: ['src/renderer/**/*.{ts,tsx}'], ...reactYouMightNotNeedAnEffect.configs.recommended },
```
Why warn first: hit count on this tree is unknown (not installed, not run). Promote each rule to error with `--suppress-rule` once its hits are read. Some sites double-report with `set-state-in-effect`; acceptable.

### 4.4 @eslint-react, cherry-picked. Try.

Not installed. Do NOT spread its presets: v5 reimplements rules-of-hooks, exhaustive-deps, set-state-in-effect and the compiler rules with different edge behaviour, so it double-reports against the official plugin. Enable only rules react-hooks lacks:

```js
import eslintReact from '@eslint-react/eslint-plugin'
{
  files: ['src/renderer/**/*.{ts,tsx}'],
  plugins: { '@eslint-react': eslintReact },
  rules: {
    '@eslint-react/no-missing-key': 'error',
    '@eslint-react/jsx-no-key-after-spread': 'error',
    '@eslint-react/no-array-index-key': 'warn',
    '@eslint-react/no-nested-lazy-component-declarations': 'error',
    '@eslint-react/no-unstable-context-value': 'warn',
    '@eslint-react/no-unstable-default-props': 'warn',
    '@eslint-react/web-api-no-leaked-event-listener': 'error',
    '@eslint-react/web-api-no-leaked-interval': 'error',
    '@eslint-react/web-api-no-leaked-timeout': 'error',
    '@eslint-react/web-api-no-leaked-resize-observer': 'error',
    '@eslint-react/dom-no-missing-button-type': 'warn',
    '@eslint-react/dom-no-unsafe-target-blank': 'error',
  },
},
```
Ids come from the plugin docs, not an install: confirm each exists in the installed version before committing. `no-leaked-conditional-rendering` (gap 10) needs type info; add it with 4.5. Skip `eslint-plugin-react` (legacy), `eslint-plugin-react-hooks-extra` (merged into @eslint-react), `eslint-plugin-react-compiler` (folded into react-hooks).

### 4.5 Type-aware typescript-eslint rules. Adopt, renderer first.

Root `tsconfig.json` has `files: []` plus references; `tsconfig.web.json` includes `src/renderer/**/*`. Point the parser at it explicitly rather than relying on `projectService` discovery. Not run; expect slower lint.

```js
{
  files: ['src/renderer/**/*.{ts,tsx}'],
  languageOptions: { parserOptions: { project: ['./tsconfig.web.json'], tsconfigRootDir: import.meta.dirname } },
  rules: {
    '@typescript-eslint/no-floating-promises': 'error',
    '@typescript-eslint/no-misused-promises': 'error',
    '@typescript-eslint/switch-exhaustiveness-check': 'error',
  },
},
```
Why: gaps 8 and 11. `no-floating-promises` keeps `ignoreVoid: true` by default, so `void load()` still passes; tighten later. Skip `strict-boolean-expressions`: noisy, and its default `allowNumber` misses `{count && <X/>}`.

### 4.6 Disable-comment discipline. Adopt.

```js
import eslintComments from '@eslint-community/eslint-plugin-eslint-comments'
{ linterOptions: { reportUnusedDisableDirectives: 'error' } },
{
  files: ['src/**/*.{ts,tsx}'],
  plugins: { '@eslint-community/eslint-comments': eslintComments },
  rules: {
    '@eslint-community/eslint-comments/require-description': 'error',
    '@eslint-community/eslint-comments/no-unlimited-disable': 'error',
    '@eslint-community/eslint-comments/no-restricted-disable': ['error', 'react-hooks/*'],
  },
},
```
Plugin not installed. Why: section 2 becomes mechanical, and it is free today (the one renderer disable already has a `--` reason). ESLint 9 reports unused directives as warn by default; `error` makes stale ones fail.

### 4.7 `no-restricted-syntax` selectors. Merge, do not append.

**WARNING: flat config does not merge rule options.** When two blocks match a file and both set `no-restricted-syntax` (or `no-restricted-imports`), the later block's array replaces the earlier one. A new block setting either rule for `src/renderer/**/*.tsx` silently deletes the atom-import bans at eslint.config.mjs:247-256, and only tests/lint-boundaries.test.ts:126 would notice. Same for the electron/Node ban at :198-216. Build every array from shared constants.

Each selector was run with core `no-restricted-syntax` and the repo's `@typescript-eslint/parser` on BAD/GOOD fixtures (every BAD line hit, GOOD file clean), then on `src/renderer` (500 files) for the counts below.

| Ban | Hits now | Verdict |
|---|---|---|
| `forwardRef` | 0 | **adopt** |
| `React.FC` / `FunctionComponent` | 0 | **adopt** |
| `Atom.*` constructor inside a component or hook | 1 (sidebar/use-sidebar-models.ts:12) | **adopt**, suppress 1 |
| `AtomRegistry.make` outside renderer-runtime.ts | 0 (the 1 legit site is exempted) | **adopt** |
| `useEffect`/`useLayoutEffect` in `.tsx` | 106 | **try** (below) |
| `<X.Provider>` | 4 in scope: components/ui chart.tsx:56, sidebar.tsx:102, tooltip.tsx:9; review/ReviewCommentsProvider.tsx:12 | **try** |
| async callback or `.then` inside `useEffect` | 18 (9 `.ts`, 9 `.tsx`) | **try** as a local warn rule, not here |
| concise effect body | 14, all void calls like `() => pinWindowAtom(...)` | **skip**: TypeScript already rejects non-void returns |
| `Effect.run*` | 3 (the workers) | **skip**: `watchtower-effect/no-run-outside-composition-root` owns it; promote that to error instead |

Merged form. Add the constants near `processBoundaryZones`, change the two existing blocks, add one exemption block:

```js
// ── Renderer syntax bans. Flat config replaces rule options per block, so every
// block that sets no-restricted-syntax spreads these shared arrays. ──
const hookOrComponent =
  ':matches(FunctionDeclaration[id.name=/^(use[A-Z]|[A-Z])/], VariableDeclarator[id.name=/^(use[A-Z]|[A-Z])/] > :function)'
const BAN_FORWARD_REF = {
  selector: "CallExpression[callee.name='forwardRef'], CallExpression[callee.property.name='forwardRef']",
  message: 'React 19: ref is a prop. Destructure ref from props instead of forwardRef.',
}
const BAN_REACT_FC = {
  selector: 'TSTypeReference[typeName.name=/^(FC|FunctionComponent)$/], TSTypeReference[typeName.right.name=/^(FC|FunctionComponent)$/]',
  message: 'Type props on the parameter: function Row(props: RowProps).',
}
const BAN_ATOM_IN_RENDER = {
  selector:
    hookOrComponent +
    " CallExpression[callee.object.name='Atom'][callee.property.name=/^(make|family|fn|readable|writable|map|keepAlive|runtime)$/]",
  message: 'Define atoms at module level (*-atoms.ts). Per-key atoms use Atom.family.',
}
const BAN_REGISTRY_MAKE = {
  selector: "CallExpression[callee.object.name='AtomRegistry'][callee.property.name='make']",
  message: 'Only app/renderer-runtime.ts creates the Atom registry (ADR 0036).',
}
const RENDERER_SYNTAX_BANS = [BAN_FORWARD_REF, BAN_REACT_FC, BAN_ATOM_IN_RENDER, BAN_REGISTRY_MAKE]
const COMPONENT_SYNTAX_BANS = [
  ...RENDERER_SYNTAX_BANS,
  {
    selector: 'ImportDeclaration[source.value="@effect/atom-react"]',
    message: 'React components consume store hooks; the renderer composition root owns RegistryContext.',
  },
  {
    selector: 'ImportDeclaration[source.value=/^effect\\/reactivity/]',
    message: 'React components consume store hooks; reactivity implementation belongs inside hooks.',
  },
]

// renderer block (src/renderer/**/*.{ts,tsx}), beside the existing no-restricted-imports:
      'no-restricted-syntax': ['error', ...RENDERER_SYNTAX_BANS],

// component block (src/renderer/**/*.tsx, ignores renderer-root.tsx): replace its array with
      'no-restricted-syntax': ['error', ...COMPONENT_SYNTAX_BANS],

// new block, after the component block:
  {
    files: ['src/renderer/app/renderer-runtime.ts'],
    rules: { 'no-restricted-syntax': ['error', ...RENDERER_SYNTAX_BANS.filter(ban => ban !== BAN_REGISTRY_MAKE)] },
  },
```
`renderer-root.tsx` is excluded from the component block, so it gets `RENDERER_SYNTAX_BANS` from the renderer block and keeps its `@effect/atom-react` import. Add lint-boundaries probes: `forwardRef` in a `.tsx` fails; `Atom.make` inside `useX` fails; `Atom.make` at module level in a `.ts` passes.

**Try: ban effects in components, allow them in named hooks.** The middle ground between a global `useEffect` ban (too many sites; agents wrap around it) and none: every effect gets a name and a home in a `use-*.ts` hook.

```js
const BAN_EFFECT_IN_COMPONENT = {
  selector:
    "CallExpression[callee.name=/^use(Layout)?Effect$/], CallExpression[callee.object.name='React'][callee.property.name=/^use(Layout)?Effect$/]",
  message:
    'Components do not own effects. Derive in render, use the event handler, or move the sync into a named use-*.ts hook. https://react.dev/learn/you-might-not-need-an-effect',
}
// COMPONENT_SYNTAX_BANS = [...RENDERER_SYNTAX_BANS, BAN_EFFECT_IN_COMPONENT, <the two import bans>]
```
Cost: 106 suppressed sites. Suppressions count per file and rule id, and the import bans share `no-restricted-syntax`: a file that drops one effect and adds an `@effect/atom-react` import stays at its count and the import passes. To keep ids separate, implement this ban (and the async-in-effect warning) as rules in the local plugin `scripts/lint/effect-rules.mjs`.

**Try: `<X.Provider>`.** Selector `JSXOpeningElement > JSXMemberExpression[property.name='Provider']`, message "React 19: render `<Ctx value>` directly." Three of the four hits are vendored shadcn files under `components/ui`; decide whether those get edited before adopting.

**Do not use `no-restricted-imports` for the effect ban.** `{ name: 'react', importNames: ['useEffect', 'useLayoutEffect'] }` misses `React.useEffect` and forces the `.tsx` block to restate the electron/Node ban, which it would otherwise replace.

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
- https://github.com/mikecann/mikecann-lint
- https://www.teamday.ai/ai/lauren-tan-spacexsi-grok-bot-11000-agent-prs-lint-rules
- `eslint.config.mjs`, `tests/lint-boundaries.test.ts`, `scripts/lint/effect-rules.mjs`, `node_modules/eslint-plugin-react-hooks` (7.1.1)
- ADR 0005 (`docs/adr/0005-sandboxed-renderer-ipc-tripwire.md`), ADR 0032 (`docs/adr/0032-effect-first-backend-architecture.md`), ADR 0036 (`docs/adr/0036-effect-renderer-composition.md`)
- Siblings: SKILL.md, effects.md, state-and-purity.md, effect-atoms.md, react-19.md
