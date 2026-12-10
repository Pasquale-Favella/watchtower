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
  'src/platform/electron/preload/rpc.ts',
  'src/platform/electron/main/main-runtime.ts',
  'src/infrastructure/runtime/engine-runtime.ts',
  'src/infrastructure/agent-harnesses/drivers/claude/driver.ts',
  'src/infrastructure/agent-harnesses/drivers/acp/driver.ts',
  'src/platform/mcp/sidecar.ts',
  'src/platform/mcp/pool.ts',
  'src/infrastructure/agent-harnesses/auth-probe.ts',
  'src/infrastructure/agent-harnesses/process-tree.ts',
  'src/platform/electron/workers/context.ts',
  'src/platform/electron/workers/client.ts',
  // db-worker thread entry point: it owns its runtime like the other worker roots.
  'src/platform/electron/workers/entry.ts',
  'src/renderer/features/workspace/right-panel/code-processing.worker.ts',
  'src/renderer/features/workspace/right-panel/csv-preview.worker.ts',
  'src/renderer/features/workspace/right-panel/file-previews/preview.worker.ts',
]
const processBoundaryZones = [
  {
    target: 'src/renderer/**',
    from: ['src/core/**', 'src/infrastructure/**', 'src/platform/**'],
    message: 'Renderer code uses shared contracts and the preload bridge (ADR 0005 / ADR 0038).',
  },
  {
    target: [
      'src/core/**',
      'src/infrastructure/**',
      'src/platform/electron/main/**',
      'src/platform/electron/workers/**',
      'src/platform/mcp/**',
    ],
    from: ['src/renderer/**', 'src/platform/electron/preload/**'],
    message: 'Backend code cannot depend on renderer or preload implementations.',
  },
  {
    target: 'src/shared/**',
    from: ['src/core/**', 'src/infrastructure/**', 'src/platform/**', 'src/renderer/**'],
    message: 'Shared contracts cannot depend on implementation or platform code.',
  },
  {
    target: 'src/core/**',
    from: ['src/infrastructure/**', 'src/platform/**', 'src/renderer/**'],
    message: 'Core declares domain policy and ports; implementations depend on core (ADR 0038).',
  },
  {
    target: 'src/infrastructure/**',
    from: ['src/core/application/**'],
    message: 'Infrastructure implements core ports; it cannot depend on application services (ADR 0038).',
  },
  {
    target: 'src/platform/electron/preload/**',
    from: ['src/core/**', 'src/infrastructure/**'],
    message: 'Preload uses shared contracts rather than engine implementations (ADR 0038).',
  },
]

// ── Renderer layering. Every directory under src/renderer/features is a
// feature; each one exposes what other features (and the orb windows) may use
// through its public.ts (data, hooks) and public-ui.ts (components). Derived from the tree, so a new feature is covered
// without editing this file. ──
const RENDERER_FEATURES = readdirSync(`${import.meta.dirname}/src/renderer/features`, { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name)
const featureDir = name => `src/renderer/features/${name}`
const rendererLayerZones = [
  {
    target: ['src/renderer/components/**', 'src/renderer/platform/**'],
    from: ['src/renderer/features/**', 'src/renderer/app/**', 'src/renderer/orb/**'],
    message: 'Components and platform sit below features and the window roots: move the shared piece down instead.',
  },
  {
    target: 'src/renderer/features/**',
    from: ['src/renderer/app/**', 'src/renderer/orb/**'],
    message: 'Features sit below the window roots: the composition root wires features, not the other way round.',
  },
  ...RENDERER_FEATURES.map(name => ({
    target: featureDir(name),
    from: RENDERER_FEATURES.filter(other => other !== name).map(featureDir),
    except: ['./public.ts', './public-ui.ts'],
    message: 'Import another feature only through its public.ts (data, hooks) or public-ui.ts (components).',
  })),
  {
    target: 'src/renderer/orb',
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
  'src/infrastructure/sqlite/sql-schema-support.ts',
  'src/infrastructure/sqlite/workspace/store-support.ts',
]
// Not migrated to SqlSchema yet. Shrinks with each migration slice; never grows.
const SQL_SCHEMA_PENDING = [
  'src/infrastructure/sqlite/ledger-config-live.ts',
  'src/infrastructure/sqlite/ledger-export-reads-live.ts',
  'src/infrastructure/sqlite/ledger-repository-codec.ts',
  'src/infrastructure/sqlite/ledger-view-reads-live.ts',
  'src/infrastructure/sqlite/port.ts',
  'src/infrastructure/sqlite/workspace/conversation-reads.ts',
  'src/infrastructure/sqlite/workspace/delegations.ts',
  'src/infrastructure/sqlite/workspace/dispatch-ownership.ts',
  'src/infrastructure/sqlite/workspace/dispatch.ts',
  'src/infrastructure/sqlite/workspace/execution-records.ts',
  'src/infrastructure/sqlite/workspace/follow-up-rows.ts',
  'src/infrastructure/sqlite/workspace/follow-ups.ts',
  'src/infrastructure/sqlite/workspace/outbox.ts',
  'src/infrastructure/sqlite/workspace/project-reads.ts',
  'src/infrastructure/sqlite/workspace/projects.ts',
  'src/infrastructure/sqlite/workspace/prompt-conversation-search.ts',
  'src/infrastructure/sqlite/workspace/read-paging.ts',
  'src/infrastructure/sqlite/workspace/runtime-intents.ts',
  'src/infrastructure/sqlite/workspace/side-chats.ts',
  'src/infrastructure/sqlite/workspace/tasks.ts',
  'src/infrastructure/sqlite/workspace/worker-recovery.ts',
]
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
      'node_modules/**',
      'out/**',
      'dist/**',
      'release/**',
      'coverage/**',
      'test-results/**',
      'playwright-report/**',
      // Kept in lockstep with .prettierignore: the vendored agent skills and
      // the hand-authored root config files are deliberately left unformatted
      // (see .prettierignore for why), so the gate does not re-litigate layout
      // on files that Prettier is not allowed to touch either.
      '.agents/**',
      'README.md',
      'electron-builder.yml',
      'electron.vite.config.ts',
      'tsconfig.json',
      'tsconfig.web.json',
      'vitest.config.ts',
    ],
  },

  // Stale disable directives fail the gate instead of piling up as warnings.
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },

  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    files: ['src/**/*.{ts,tsx,mts,cts}'],
    plugins: { 'import-x': importX, effect: effectPlugin, 'watchtower-effect': effectLintPlugin },
    settings: {
      'import-x/resolver-next': [
        createTypeScriptImportResolver({
          project: ['tsconfig.node.json', 'tsconfig.web.json', 'tsconfig.test.json'],
          noWarnOnMultipleProjects: true,
        }),
      ],
    },
    rules: {
      'import-x/no-restricted-paths': ['error', { basePath: import.meta.dirname, zones: processBoundaryZones }],
      'effect/no-import-from-barrel-package': ['error', { packageNames: ['effect'] }],
      'watchtower-effect/no-run-outside-composition-root': ['error', EFFECT_COMPOSITION_ROOTS],
      'watchtower-effect/no-bare-throw-in-sync': 'error',
    },
  },
  {
    // Disable-comment discipline (react skill, lint.md 2 and 4.6): every
    // disable names its rule and says why; react-hooks rules are never
    // disabled — restructure the code instead.
    files: ['src/**/*.{ts,tsx,mts,cts}'],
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
    files: ['scripts/**/*', 'tests/fixtures/**/*.cjs', 'electron-builder.config.cjs'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },

  // ── Process-aware language options ──────────────────────────────────────
  {
    files: [
      'electron-builder.config.cjs',
      'src/core/**/*.{ts,mts,cts}',
      'src/infrastructure/**/*.{ts,mts,cts}',
      'src/platform/**/*.{ts,mts,cts}',
      'src/platform/electron/main/**/*.{ts,mts,cts}',
      'src/platform/electron/preload/**/*.ts',
      'scripts/**/*.?(c|m)js',
      'tests/**/*.ts',
      'tests/fixtures/**/*.cjs',
    ],
    languageOptions: { globals: { ...globals.node, ...globals.es2023 } },
  },
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser, ...globals.es2023 } },
  },
  {
    // Shared is imported by both processes (spec: "importable from both"), so
    // it gets both environments. (`no-undef` is off for TS anyway — this is
    // documentation the config checker enforces structurally elsewhere.)
    files: ['src/shared/**/*.ts'],
    languageOptions: { globals: { ...globals.node, ...globals.browser, ...globals.es2023 } },
  },
  {
    files: ['e2e/**/*.{ts,mts}', 'playwright.config.ts'],
    languageOptions: { globals: { ...globals.node, ...globals.es2023 } },
  },

  // ── Renderer (TypeScript + React) ───────────────────────────────────────
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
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
    files: ['src/renderer/**/*.{ts,tsx}'],
    ...reactYouMightNotNeedAnEffect.configs.recommended,
    rules: Object.fromEntries(
      Object.keys(reactYouMightNotNeedAnEffect.configs.recommended.rules).map(rule => [rule, 'error']),
    ),
  },
  {
    // @eslint-react, cherry-picked: only rules eslint-plugin-react-hooks lacks.
    // Its presets reimplement rules-of-hooks, exhaustive-deps and the compiler
    // rules and would double-report, so none is spread here.
    files: ['src/renderer/**/*.{ts,tsx}'],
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
    files: ['src/renderer/**/*.{ts,tsx}'],
    ignores: ['src/renderer/**/__boundary-probe.*'],
    languageOptions: {
      parserOptions: { project: ['./tsconfig.web.json'], tsconfigRootDir: import.meta.dirname },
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
    files: ['src/renderer/**/*.tsx'],
    rules: { 'watchtower-effect/no-effect-in-component': 'error' },
  },

  {
    files: ['src/renderer/**/*.tsx'],
    ignores: ['src/renderer/app/renderer-root.tsx'],
    rules: {
      'import-x/no-restricted-paths': [
        'error',
        {
          basePath: import.meta.dirname,
          zones: [
            ...processBoundaryZones,
            ...[
              'src/renderer/**/atoms.ts',
              'src/renderer/**/*-atoms.ts',
              'src/renderer/platform/atoms/**',
              'src/renderer/platform/renderer-runtime.ts',
              'src/renderer/platform/hooks/use-remote-query.ts',
              'src/renderer/platform/lib/application-rpc.ts',
              'src/renderer/platform/lib/atom-rpc.ts',
            ].map(from => ({
              target: 'src/renderer/**',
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
    files: ['src/renderer/components/ui/**/*.tsx'],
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
    files: ['src/renderer/**/*.{ts,tsx}'],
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
    files: ['src/renderer/platform/renderer-runtime.ts'],
    rules: { 'no-restricted-syntax': ['error', ...RENDERER_SYNTAX_BANS.filter(ban => ban !== BAN_REGISTRY_MAKE)] },
  },

  // ── Main + preload + shared + scripts/tests (no React) ──────────────────
  {
    files: [
      'src/platform/electron/main/**/*.ts',
      'src/core/**/*.ts',
      'src/infrastructure/**/*.ts',
      'src/platform/electron/preload/**/*.ts',
      'src/shared/**/*.ts',
      'scripts/**/*',
      'tests/**/*.ts',
      'e2e/**/*',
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
    files: ['tests/**/*.ts'],
    plugins: { 'watchtower-tests': testRatchetPlugin },
    rules: testRatchetRules(),
  },
  {
    // Main must not reach back into the renderer (ADR 0023: the data plane has
    // no view dependency) nor into the bridge implementation.
    files: ['src/platform/**/*.ts', 'src/core/**/*.ts', 'src/infrastructure/**/*.ts'],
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
    files: ['src/core/**/*.ts', 'src/infrastructure/**/*.ts'],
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
    files: ['src/shared/**/*.ts'],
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
    files: ['src/platform/electron/preload/**/*.ts'],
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
    // input with the helpers below, never with an inline `Schema.decodeUnknown*`. The two helper homes are exempt;
    // SQL_SCHEMA_PENDING lists the modules not migrated yet. Remove a file from it in the change that migrates it;
    // never add one.
    files: ['src/infrastructure/sqlite/**/*.ts'],
    ignores: [...SQL_SCHEMA_HELPERS, ...SQL_SCHEMA_PENDING],
    rules: { 'no-restricted-syntax': ['error', ...SQL_SCHEMA_SYNTAX_BANS] },
  },

  // ── Prettier owns formatting: disable conflicting stylistic rules last ──
  prettierConfig,
)
