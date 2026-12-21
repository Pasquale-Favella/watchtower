// ESLint v9 owns React and repository-specific rules. The TypeScript-aware
// import resolver enforces process boundaries through resolved paths, including
// TypeScript aliases and arbitrarily deep relative imports. Effect's language
// service runs through `lint:effect`; local AST rules cover composition roots
// and throws inside `Effect.sync`, where failures become defects. Prettier owns
// formatting, and Effect's plugin enforces subpath imports from the Effect
// package.
//
// Vendored `.agents/` content and hand-authored root configuration files stay
// excluded from lint and formatting as listed below.
import { readdirSync } from 'node:fs'
import { builtinModules } from 'node:module'
import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import importX from 'eslint-plugin-import-x'
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript'
import effectPlugin from '@effect/eslint-plugin'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import simpleImportSort from 'eslint-plugin-simple-import-sort'
import reactYouMightNotNeedAnEffect from 'eslint-plugin-react-you-might-not-need-an-effect'
import eslintReact from '@eslint-react/eslint-plugin'
import eslintComments from '@eslint-community/eslint-plugin-eslint-comments'
import prettierConfig from 'eslint-config-prettier'
import { effectLintPlugin } from './scripts/lint/effect-rules.mjs'
import { testRatchetPlugin, testRatchetRules } from './scripts/lint/test-ratchet-rules.mjs'

// Every Node builtin, bare and `node:`-prefixed, derived from the running
// runtime — no hand-kept denylist that silently omits `assert`/`buffer`/`url`
// et al. (PR #137 review). A superset across Node versions is fine: every
// entry is something the renderer must never import (ADR 0005).
const bareNodeCores = builtinModules.filter(name => !name.startsWith('node:') && !name.startsWith('_'))

// ── Composition-root policy (ADR 0032) ──
// These files own a process runtime or adapt an external Promise/callback
// contract. Other main-process modules return Effects to their owner.
const EFFECT_COMPOSITION_ROOTS = [
  'apps/desktop/src/platform/electron/preload/rpc.ts',
  // The desktop shell (ADR 0060): its runtime, its launch settings and the server's host connection.
  'apps/desktop/src/platform/electron/main/index.ts',
  'apps/desktop/src/platform/electron/main/desktop-config.ts',
  'apps/desktop/src/platform/electron/main/server/server-host.ts',
  'apps/server/src/main-runtime.ts',
  // The server's composition root and process entry (ADR 0060).
  'apps/server/src/server.ts',
  'apps/server/src/bin.ts',
  // Electron's before-quit callback: the quit phases run on the Effect Clock outside the runtime they dispose.
  'packages/infrastructure/src/runtime/quit-coordinator.ts',
  // The exit watchdog runs after the quit disposed the main runtime, on an unref'd clock of its own.
  'apps/desktop/src/platform/electron/main/exit-watchdog.ts',
  'packages/infrastructure/src/runtime/engine-runtime.ts',
  'packages/infrastructure/src/agent-harnesses/drivers/claude/driver.ts',
  'packages/infrastructure/src/agent-harnesses/drivers/acp/driver.ts',
  'packages/infrastructure/src/agent-harnesses/auth-probe.ts',
  'apps/server/src/workers/context.ts',
  'apps/server/src/workers/client.ts',
  // db-worker thread entry point: it owns its runtime like the other worker roots.
  'apps/server/src/workers/entry.ts',
  'apps/desktop/src/renderer/features/workspace/right-panel/code-processing.worker.ts',
  'apps/desktop/src/renderer/features/workspace/right-panel/csv-preview.worker.ts',
  'apps/desktop/src/renderer/features/workspace/right-panel/file-previews/preview.worker.ts',
]
const processBoundaryZones = [
  {
    target: 'apps/desktop/src/renderer/**',
    from: ['packages/core/src/**', 'packages/infrastructure/src/**', 'apps/desktop/src/platform/**', 'apps/server/**'],
    message: 'Renderer code uses shared contracts and the preload bridge (ADR 0005 / ADR 0038).',
  },
  {
    target: [
      'packages/core/src/**',
      'packages/infrastructure/src/**',
      'apps/desktop/src/platform/electron/main/**',
      'apps/server/src/**',
    ],
    from: ['apps/desktop/src/renderer/**', 'apps/desktop/src/platform/electron/preload/**'],
    message: 'Backend code cannot depend on renderer or preload implementations.',
  },
  {
    target: 'packages/shared/src/**',
    from: [
      'packages/core/src/**',
      'packages/infrastructure/src/**',
      'apps/desktop/src/platform/**',
      'apps/desktop/src/renderer/**',
      'apps/server/**',
    ],
    message: 'Shared contracts cannot depend on implementation or platform code.',
  },
  {
    target: 'packages/core/src/**',
    from: [
      'packages/infrastructure/src/**',
      'apps/desktop/src/platform/**',
      'apps/desktop/src/renderer/**',
      'apps/server/**',
    ],
    message: 'Core declares domain policy and ports; implementations depend on core (ADR 0038).',
  },
  {
    target: 'packages/infrastructure/src/**',
    from: ['apps/server/**', 'apps/desktop/**'],
    message: 'Infrastructure is shared by the apps; it cannot depend on either of them (ADR 0060).',
  },
  {
    target: 'apps/server/src/**',
    from: ['apps/desktop/**'],
    message:
      'The Watchtower server runs without the desktop shell; native capabilities reach it over the host connection (ADR 0060).',
  },
  {
    target: 'apps/desktop/src/platform/electron/main/**',
    from: ['apps/server/src/**'],
    message: 'The shell talks to the Watchtower server over RPC, never by importing its modules (ADR 0060).',
  },
  {
    target: 'packages/infrastructure/src/**',
    from: ['packages/core/src/application/**'],
    message: 'Infrastructure implements core ports; it cannot depend on application services (ADR 0038).',
  },
  {
    target: 'apps/desktop/src/platform/electron/preload/**',
    from: ['packages/core/src/**', 'packages/infrastructure/src/**'],
    message: 'Preload uses shared contracts rather than engine implementations (ADR 0038).',
  },
]

// ── Renderer layering. Every directory under src/renderer/features is a
// feature; each one exposes what other features (and the orb windows) may use
// through its public.ts (data, hooks) and public-ui.ts (components). Derived from the tree, so a new feature is covered
// without editing this file. ──
const RENDERER_FEATURES = readdirSync(`${import.meta.dirname}/apps/desktop/src/renderer/features`, {
  withFileTypes: true,
})
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name)
const featureDir = name => `apps/desktop/src/renderer/features/${name}`
const rendererLayerZones = [
  {
    target: ['apps/desktop/src/renderer/components/**', 'apps/desktop/src/renderer/platform/**'],
    from: [
      'apps/desktop/src/renderer/features/**',
      'apps/desktop/src/renderer/app/**',
      'apps/desktop/src/renderer/orb/**',
    ],
    message: 'Components and platform sit below features and the window roots: move the shared piece down instead.',
  },
  {
    target: 'apps/desktop/src/renderer/features/**',
    from: ['apps/desktop/src/renderer/app/**', 'apps/desktop/src/renderer/orb/**'],
    message: 'Features sit below the window roots: the composition root wires features, not the other way round.',
  },
  ...RENDERER_FEATURES.map(name => ({
    target: featureDir(name),
    from: RENDERER_FEATURES.filter(other => other !== name).map(featureDir),
    except: ['./public.ts', './public-ui.ts'],
    message: 'Import another feature only through its public.ts (data, hooks) or public-ui.ts (components).',
  })),
  {
    target: 'apps/desktop/src/renderer/orb',
    from: RENDERER_FEATURES.map(featureDir),
    except: ['./public.ts', './public-ui.ts'],
    message: 'Import a feature only through its public.ts (data, hooks) or public-ui.ts (components).',
  },
]

// ── Renderer syntax bans (react skill, lint.md 4.7). Flat config replaces rule
// options per block, so every block that sets no-restricted-syntax spreads
// these shared arrays instead of restating (and silently dropping) a ban. ──
const hookOrComponent =
  ':matches(FunctionDeclaration[id.name=/^(use[A-Z]|[A-Z])/], VariableDeclarator[id.name=/^(use[A-Z]|[A-Z])/] > :function)'
const BAN_FORWARD_REF = {
  selector: "CallExpression[callee.name='forwardRef'], CallExpression[callee.property.name='forwardRef']",
  message: 'React 19: ref is a prop. Destructure ref from props instead of forwardRef.',
}
const BAN_REACT_FC = {
  selector:
    'TSTypeReference[typeName.name=/^(FC|FunctionComponent)$/], TSTypeReference[typeName.right.name=/^(FC|FunctionComponent)$/]',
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
  message: 'Only platform/renderer-runtime.ts creates the Atom registry (ADR 0036).',
}
const BAN_CONTEXT_PROVIDER = {
  selector: "JSXOpeningElement > JSXMemberExpression[property.name='Provider']",
  message: 'React 19: render <Ctx value={...}> directly instead of <Ctx.Provider>.',
}
const RENDERER_SYNTAX_BANS = [
  BAN_FORWARD_REF,
  BAN_REACT_FC,
  BAN_ATOM_IN_RENDER,
  BAN_REGISTRY_MAKE,
  BAN_CONTEXT_PROVIDER,
]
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

// ── Typed SQL access (ADR 0053). Inline Schema.decodeUnknown* is banned in the
// owned SQLite stores; rows decode through SqlSchema, untyped input through
// decodeInput (workspace/store-support.ts). ──
const SQL_SCHEMA_HELPERS = [
  'packages/infrastructure/src/sqlite/sql-schema-support.ts',
  'packages/infrastructure/src/sqlite/workspace/store-support.ts',
]
// Not migrated to SqlSchema yet. Shrinks with each migration slice; never grows.
const SQL_SCHEMA_SYNTAX_BANS = [
  {
    selector: "MemberExpression[object.name='Schema'][property.name=/^decodeUnknown/]",
    message:
      'Read rows with a SqlSchema query (findAll/findOne/findOneOption) and map failures with orInvalidData/storedData; validate untyped input with decodeInput. See ADR 0053.',
  },
  {
    selector: "ImportDeclaration[source.value='effect/Schema'] ImportSpecifier[imported.name=/^decodeUnknown/]",
    message: 'Read rows with a SqlSchema query and validate untyped input with decodeInput. See ADR 0053.',
  },
]

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/out/**',
      '**/dist/**',
      '**/release/**',
      '**/coverage/**',
      '**/test-results/**',
      '**/playwright-report/**',
      // Kept in lockstep with .prettierignore: the vendored agent skills and
      // the hand-authored root config files are deliberately left unformatted
      // (see .prettierignore for why), so the gate does not re-litigate layout
      // on files that Prettier is not allowed to touch either.
      '.agents/**',
      'README.md',
      'apps/desktop/electron-builder.yml',
      'apps/desktop/electron.vite.config.ts',
      'tsconfig.json',
      'apps/desktop/tsconfig.web.json',
      'apps/desktop/vitest.config.ts',
    ],
  },

  // Stale disable directives fail the gate instead of piling up as warnings.
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },

  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    files: ['{apps/*,packages/{shared,core,infrastructure}}/src/**/*.{ts,tsx,mts,cts}'],
    plugins: { 'import-x': importX, effect: effectPlugin, 'watchtower-effect': effectLintPlugin },
    settings: {
      'import-x/resolver-next': [
        createTypeScriptImportResolver({
          project: [
            'tsconfig.json',
            'packages/*/tsconfig*.json',
            'apps/desktop/tsconfig.*.json',
            'apps/server/tsconfig*.json',
          ],
          noWarnOnMultipleProjects: true,
        }),
      ],
    },
    rules: {
      'import-x/no-restricted-paths': ['error', { basePath: import.meta.dirname, zones: processBoundaryZones }],
      // Package boundaries (ADR 0058): source imports only what its own package.json declares, so the layering
      // above is also a dependency graph. The desktop app bundles the engine packages, which it lists as dev
      // dependencies, and shared contracts take React types from a peer.
      'import-x/no-extraneous-dependencies': [
        'error',
        { devDependencies: true, peerDependencies: true, optionalDependencies: false, includeTypes: true },
      ],
      'effect/no-import-from-barrel-package': ['error', { packageNames: ['effect'] }],
      'watchtower-effect/no-run-outside-composition-root': ['error', EFFECT_COMPOSITION_ROOTS],
      'watchtower-effect/no-bare-throw-in-sync': 'error',
      // Effect idioms (docs/agents/effect.md, "Lint rules"). Each has zero violations; the fixable ones carry
      // an ESLint fixer, so `npm run lint:fix` applies the rewrite.
      'watchtower-effect/prefer-catch-tags': 'error',
      'watchtower-effect/prefer-effect-fn': 'error',
      'watchtower-effect/no-inline-schema-compile': 'error',
      'watchtower-effect/no-check-scan-abort': 'error',
      'watchtower-effect/no-write-file-sync': 'error',
      'watchtower-effect/no-fiber-collection': 'error',
    },
  },
  {
    // Disable-comment discipline (react skill, lint.md 2 and 4.6): every
    // disable names its rule and says why; react-hooks rules are never
    // disabled — restructure the code instead.
    files: ['{apps/*,packages/{shared,core,infrastructure}}/src/**/*.{ts,tsx,mts,cts}'],
    plugins: { '@eslint-community/eslint-comments': eslintComments },
    rules: {
      '@eslint-community/eslint-comments/require-description': 'error',
      '@eslint-community/eslint-comments/no-unlimited-disable': 'error',
      '@eslint-community/eslint-comments/no-restricted-disable': ['error', 'react-hooks/*'],
    },
  },
  {
    // Scaffold warn-first set (#136): the existing tree violates these
    // pervasively (baseline @ b7be8d9: 597 non-null assertions, 241
    // unsorted import/export blocks, 62 unused vars, 8 control-char
    // sanitizer regexes, 7 dynamic cache deletes). The gate stays green
    // while behavior is unchanged; the follow-up promotes each to error
    // with its own cleanup diff instead of one giant reformatting PR.
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'warn',
      '@typescript-eslint/no-unused-vars': 'warn',
      '@typescript-eslint/no-dynamic-delete': 'warn',
      'no-control-regex': 'warn',
    },
  },
  {
    // Build scripts and worker fixtures use CJS (`require` + `__dirname`) — the
    // `no-require-imports` rule from strict does not apply to them.
    files: [
      '{scripts,packages/*/scripts,apps/*/scripts}/**/*',
      '{tests,packages/*/tests,apps/*/tests}/fixtures/**/*.cjs',
      'apps/desktop/electron-builder.config.cjs',
    ],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },

  // ── Process-aware language options ──────────────────────────────────────
  {
    files: [
      'apps/desktop/electron-builder.config.cjs',
      'packages/core/src/**/*.{ts,mts,cts}',
      'packages/infrastructure/src/**/*.{ts,mts,cts}',
      'apps/desktop/src/platform/**/*.{ts,mts,cts}',
      'apps/desktop/src/platform/electron/main/**/*.{ts,mts,cts}',
      'apps/server/src/**/*.{ts,mts,cts}',
      'apps/desktop/src/platform/electron/preload/**/*.ts',
      '{scripts,packages/*/scripts,apps/*/scripts}/**/*.?(c|m)js',
      '{tests,packages/*/tests,packages/test-support/src,apps/*/tests}/**/*.ts',
      '{tests,packages/*/tests,apps/*/tests}/fixtures/**/*.cjs',
    ],
    languageOptions: { globals: { ...globals.node, ...globals.es2023 } },
  },
  {
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser, ...globals.es2023 } },
  },
  {
    // Shared is imported by both processes (spec: "importable from both"), so
    // it gets both environments. (`no-undef` is off for TS anyway — this is
    // documentation the config checker enforces structurally elsewhere.)
    files: ['packages/shared/src/**/*.ts'],
    languageOptions: { globals: { ...globals.node, ...globals.browser, ...globals.es2023 } },
  },
  {
    files: ['apps/desktop/e2e/**/*.{ts,mts}', 'apps/desktop/playwright.config.ts'],
    languageOptions: { globals: { ...globals.node, ...globals.es2023 } },
  },

  // ── Renderer (TypeScript + React) ───────────────────────────────────────
  {
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
      'simple-import-sort': simpleImportSort,
    },
    rules: {
      // Every new rule here is an error for new code. Existing sites of a new
      // rule are baselined with `eslint --suppress-rule` and pruned in their own
      // diffs (react skill, lint.md). Never downgrade a rule to warn.
      ...reactHooks.configs.flat['recommended-latest'].rules,
      'react-hooks/exhaustive-deps': 'error',
      'react-hooks/no-deriving-state-in-effects': 'error',
      'react-hooks/capitalized-calls': 'error',
      // Not memo-dependencies: on this tree it reports deps read inside try
      // blocks or nested callbacks as "unnecessary" (all 4 hits were real
      // dependencies), contradicting exhaustive-deps.
      'watchtower-effect/no-async-effect': 'error',
      'react-refresh/only-export-components': 'warn',
      // Warn-first with the rest of the scaffold set (241 unsorted blocks
      // in the baseline) — promote to error in the follow-up.
      'simple-import-sort/imports': 'warn',
      'simple-import-sort/exports': 'warn',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'electron',
              message:
                'Renderer is sandboxed (ADR 0005) — reach Electron only through the preload bridge (`window.api`).',
            },
          ],
          patterns: [
            {
              regex: `^(?:node:|(?:${bareNodeCores.join('|')})(?:/|$))`,
              message:
                'Renderer is sandboxed (ADR 0005) — Node APIs live in main/preload, exposed via the preload bridge.',
            },
          ],
        },
      ],
      'no-restricted-syntax': ['error', ...RENDERER_SYNTAX_BANS],
    },
  },
  {
    // Effects that should be derived state, event handlers or key resets
    // (react.dev "You Might Not Need an Effect"); every rule is an error.
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    ...reactYouMightNotNeedAnEffect.configs.recommended,
    rules: Object.fromEntries(
      Object.keys(reactYouMightNotNeedAnEffect.configs.recommended.rules).map(rule => [rule, 'error']),
    ),
  },
  {
    // @eslint-react, cherry-picked: only rules eslint-plugin-react-hooks lacks.
    // Its presets reimplement rules-of-hooks, exhaustive-deps and the compiler
    // rules and would double-report, so none is spread here.
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    plugins: { '@eslint-react': eslintReact },
    rules: {
      '@eslint-react/no-missing-key': 'error',
      '@eslint-react/jsx-no-key-after-spread': 'error',
      '@eslint-react/no-array-index-key': 'error',
      '@eslint-react/no-nested-lazy-component-declarations': 'error',
      '@eslint-react/no-unstable-context-value': 'error',
      '@eslint-react/no-unstable-default-props': 'error',
      '@eslint-react/web-api-no-leaked-event-listener': 'error',
      '@eslint-react/web-api-no-leaked-interval': 'error',
      '@eslint-react/web-api-no-leaked-timeout': 'error',
      '@eslint-react/web-api-no-leaked-resize-observer': 'error',
      '@eslint-react/dom-no-missing-button-type': 'error',
      '@eslint-react/dom-no-unsafe-target-blank': 'error',
    },
  },
  {
    // Type-aware rules, renderer only. The root tsconfig.json has `files: []`,
    // so the parser is pointed at tsconfig.web.json (which includes
    // src/renderer/**) rather than relying on project discovery. The virtual
    // probes linted by tests/lint-boundaries.test.ts exist in no program.
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    ignores: ['apps/desktop/src/renderer/**/__boundary-probe.*'],
    languageOptions: {
      parserOptions: { project: ['./apps/desktop/tsconfig.web.json'], tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@eslint-react/no-leaked-conditional-rendering': 'error',
    },
  },
  {
    // Components do not own effects: every effect gets a name and a home in a
    // use-*.ts hook (react skill). Own rule id, so suppressions stay per rule.
    files: ['apps/desktop/src/renderer/**/*.tsx'],
    rules: { 'watchtower-effect/no-effect-in-component': 'error' },
  },

  {
    files: ['apps/desktop/src/renderer/**/*.tsx'],
    ignores: ['apps/desktop/src/renderer/app/renderer-root.tsx'],
    rules: {
      'import-x/no-restricted-paths': [
        'error',
        {
          basePath: import.meta.dirname,
          zones: [
            ...processBoundaryZones,
            ...[
              'apps/desktop/src/renderer/**/atoms.ts',
              'apps/desktop/src/renderer/**/*-atoms.ts',
              'apps/desktop/src/renderer/platform/atoms/**',
              'apps/desktop/src/renderer/platform/renderer-runtime.ts',
              'apps/desktop/src/renderer/platform/hooks/use-remote-query.ts',
              'apps/desktop/src/renderer/platform/lib/application-rpc.ts',
              'apps/desktop/src/renderer/platform/lib/atom-rpc.ts',
            ].map(from => ({
              target: 'apps/desktop/src/renderer/**',
              from,
              message:
                'React components consume store hooks. Atom, registry and query orchestration belong inside those hooks.',
            })),
          ],
        },
      ],
      'no-restricted-syntax': ['error', ...COMPONENT_SYNTAX_BANS],
    },
  },
  {
    // Vendored shadcn primitives keep their upstream <Ctx.Provider> shape.
    files: ['apps/desktop/src/renderer/components/ui/**/*.tsx'],
    rules: {
      'no-restricted-syntax': ['error', ...COMPONENT_SYNTAX_BANS.filter(ban => ban !== BAN_CONTEXT_PROVIDER)],
    },
  },
  {
    // Renderer layering (rendererLayerZones): components and platform sit below
    // features, features below the window roots (app/, orb/), and features reach
    // each other only through public.ts. The import-x plugin is registered again
    // under its own namespace because flat config keeps one option set per rule:
    // reusing import-x/no-restricted-paths would replace the process-boundary and
    // atom zones above.
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    plugins: { 'renderer-boundaries': importX },
    rules: {
      'renderer-boundaries/no-restricted-paths': [
        'error',
        { basePath: import.meta.dirname, zones: rendererLayerZones },
      ],
    },
  },
  {
    // The renderer composition root is the one place that creates the registry.
    files: ['apps/desktop/src/renderer/platform/renderer-runtime.ts'],
    rules: { 'no-restricted-syntax': ['error', ...RENDERER_SYNTAX_BANS.filter(ban => ban !== BAN_REGISTRY_MAKE)] },
  },

  // ── Main + preload + shared + scripts/tests (no React) ──────────────────
  {
    files: [
      'apps/desktop/src/platform/electron/main/**/*.ts',
      'apps/server/src/**/*.ts',
      'packages/core/src/**/*.ts',
      'packages/infrastructure/src/**/*.ts',
      'apps/desktop/src/platform/electron/preload/**/*.ts',
      'packages/shared/src/**/*.ts',
      '{scripts,packages/*/scripts,apps/*/scripts}/**/*',
      '{tests,packages/*/tests,packages/test-support/src,apps/*/tests}/**/*.ts',
      'apps/desktop/e2e/**/*',
    ],
    plugins: { 'simple-import-sort': simpleImportSort },
    rules: {
      // Warn-first with the rest of the scaffold set — promote in follow-up.
      'simple-import-sort/imports': 'warn',
      'simple-import-sort/exports': 'warn',
      // Every site is an intentional `catch {}` swallow (cache reads, mtime
      // probes, best-effort parses) — not an accidentally empty block.
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    // Test ratchets (docs/agents/effect-services.md): manual Effect.run* calls,
    // polling loops and real-time timers in tests only go down. Each file's
    // budget lives in scripts/lint/test-ratchets.json; lower it with
    // `node scripts/lint/test-ratchets.mjs --write` after a migration.
    files: ['{tests,packages/*/tests,packages/test-support/src,apps/*/tests}/**/*.ts'],
    plugins: { 'watchtower-tests': testRatchetPlugin },
    rules: testRatchetRules(),
  },
  {
    // Main must not reach back into the renderer (ADR 0023: the data plane has
    // no view dependency) nor into the bridge implementation.
    files: [
      'apps/desktop/src/platform/**/*.ts',
      'apps/server/src/**/*.ts',
      'packages/core/src/**/*.ts',
      'packages/infrastructure/src/**/*.ts',
    ],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'window', message: "Main has no DOM — did you mean Electron's BrowserWindow?" },
        { name: 'document', message: 'Main has no DOM — renderer-only global.' },
        { name: 'navigator', message: 'Main has no DOM — renderer-only global.' },
        { name: 'localStorage', message: 'Main has no DOM storage — persist via the ledger or settings file.' },
      ],
    },
  },
  {
    files: ['packages/core/src/**/*.ts', 'packages/infrastructure/src/**/*.ts', 'apps/server/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?:electron(?:$|[/-])|@electron/|react(?:$|[/-])|@effect/atom-react(?:$|/))',
              message: 'Engine code depends on Node and shared contracts, not Electron or React (ADR 0038).',
            },
          ],
        },
      ],
    },
  },
  {
    // Shared is imported by every process: no Electron, no process sources.
    files: ['packages/shared/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [{ name: 'electron', message: 'Shared code runs in every process — keep Electron in main/preload.' }],
        },
      ],
    },
  },

  {
    // Preload is the sandbox seam: Electron + main *types* in, nothing else.
    // `allowTypeImports` keeps the IPC wire-type contract (`import type` from
    // ../main/**) while a value import from main — the thing that would break
    // the sandbox — fails the gate. The tree has zero value imports today.
    files: ['apps/desktop/src/platform/electron/preload/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/main/**'],
              allowTypeImports: true,
              message:
                'Preload may only take types from main (IPC wire contract) — a value import drags main code across the sandbox seam.',
            },
          ],
        },
      ],
    },
  },

  {
    // Typed SQL access (ADR 0053): owned SQLite stores read rows through `SqlSchema` queries and validate untyped
    // input with the helpers below, never with an inline `Schema.decodeUnknown*`. The two helper homes are exempt.
    files: ['packages/infrastructure/src/sqlite/**/*.ts'],
    ignores: SQL_SCHEMA_HELPERS,
    rules: { 'no-restricted-syntax': ['error', ...SQL_SCHEMA_SYNTAX_BANS] },
  },

  // ── Prettier owns formatting: disable conflicting stylistic rules last ──
  prettierConfig,
)
