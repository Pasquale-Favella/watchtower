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

// Derived from the running Node, so no builtin is missed; extra entries are harmless, because the
// renderer may import none of them (ADR 0005).
const bareNodeCores = builtinModules.filter(name => !name.startsWith('node:') && !name.startsWith('_'))

// These files own a process runtime or adapt an external Promise or callback contract; other
// main-process modules return Effects to their owner (ADR 0032).
const EFFECT_COMPOSITION_ROOTS = [
  'apps/desktop/src/platform/electron/preload/rpc.ts',
  'apps/desktop/src/platform/electron/main/index.ts',
  'apps/desktop/src/platform/electron/main/desktop-config.ts',
  'apps/server/src/main-runtime.ts',
  'apps/server/src/server.ts',
  'apps/server/src/bin.ts',
  'apps/cli/src/main.ts',
  // Electron's before-quit callback: the quit phases run outside the runtime they dispose.
  'packages/infrastructure/src/runtime/quit-coordinator.ts',
  // Runs after the quit disposed the main runtime, on a clock of its own.
  'apps/desktop/src/platform/electron/main/exit-watchdog.ts',
  'packages/infrastructure/src/runtime/engine-runtime.ts',
  'packages/infrastructure/src/agent-harnesses/drivers/claude/driver.ts',
  'packages/infrastructure/src/agent-harnesses/drivers/acp/driver.ts',
  'packages/infrastructure/src/agent-harnesses/auth-probe.ts',
  'apps/server/src/workers/context.ts',
  'apps/server/src/workers/client.ts',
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
    target: 'apps/cli/src/**',
    from: ['apps/server/src/**', 'apps/desktop/**', 'packages/core/src/**', 'packages/infrastructure/src/**'],
    message: 'The command line is a client: it reaches the engine only through shared contracts (ADR 0060).',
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

// Read from the tree, so a new feature is covered without editing this file. Other features may
// import only its public.ts and public-ui.ts.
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

// Flat config replaces rule options per block, so every block that sets no-restricted-syntax must
// spread these arrays or it silently drops a ban.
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

const SQL_SCHEMA_HELPERS = [
  'packages/infrastructure/src/sqlite/sql-schema-support.ts',
  'packages/infrastructure/src/sqlite/workspace/store-support.ts',
]
// Not migrated to SqlSchema yet. Only shrinks.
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
      // Keep in sync with .prettierignore.
      '.agents/**',
      'README.md',
      'apps/desktop/electron-builder.yml',
      'apps/desktop/electron.vite.config.ts',
      'tsconfig.json',
      'apps/desktop/tsconfig.web.json',
      'apps/desktop/vitest.config.ts',
    ],
  },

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
            'apps/cli/tsconfig*.json',
          ],
          noWarnOnMultipleProjects: true,
        }),
      ],
    },
    rules: {
      'import-x/no-restricted-paths': ['error', { basePath: import.meta.dirname, zones: processBoundaryZones }],
      // Source imports only what its own package.json declares. The desktop app lists the engine
      // packages it bundles as dev dependencies, and shared contracts take React types from a peer
      // (ADR 0058).
      'import-x/no-extraneous-dependencies': [
        'error',
        { devDependencies: true, peerDependencies: true, optionalDependencies: false, includeTypes: true },
      ],
      'effect/no-import-from-barrel-package': ['error', { packageNames: ['effect'] }],
      'watchtower-effect/no-run-outside-composition-root': ['error', EFFECT_COMPOSITION_ROOTS],
      'watchtower-effect/no-bare-throw-in-sync': 'error',
      'watchtower-effect/prefer-catch-tags': 'error',
      'watchtower-effect/prefer-effect-fn': 'error',
      'watchtower-effect/no-inline-schema-compile': 'error',
      'watchtower-effect/no-check-scan-abort': 'error',
      'watchtower-effect/no-write-file-sync': 'error',
      'watchtower-effect/no-fiber-collection': 'error',
    },
  },
  {
    // react-hooks rules are never disabled: restructure the code instead.
    files: ['{apps/*,packages/{shared,core,infrastructure}}/src/**/*.{ts,tsx,mts,cts}'],
    plugins: { '@eslint-community/eslint-comments': eslintComments },
    rules: {
      '@eslint-community/eslint-comments/require-description': 'error',
      '@eslint-community/eslint-comments/no-unlimited-disable': 'error',
      '@eslint-community/eslint-comments/no-restricted-disable': ['error', 'react-hooks/*'],
    },
  },
  {
    // The existing tree violates these widely, so they only warn; promote each to error with its
    // own cleanup.
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'warn',
      '@typescript-eslint/no-unused-vars': 'warn',
      '@typescript-eslint/no-dynamic-delete': 'warn',
      'no-control-regex': 'warn',
    },
  },
  {
    files: [
      '{scripts,packages/*/scripts,apps/*/scripts}/**/*',
      '{tests,packages/*/tests,apps/*/tests}/fixtures/**/*.cjs',
      'apps/desktop/electron-builder.config.cjs',
    ],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },

  {
    files: [
      'apps/desktop/electron-builder.config.cjs',
      'packages/core/src/**/*.{ts,mts,cts}',
      'packages/infrastructure/src/**/*.{ts,mts,cts}',
      'apps/desktop/src/platform/**/*.{ts,mts,cts}',
      'apps/desktop/src/platform/electron/main/**/*.{ts,mts,cts}',
      'apps/server/src/**/*.{ts,mts,cts}',
      'apps/cli/src/**/*.{ts,mts,cts}',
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
    files: ['apps/desktop/src/renderer/public/*.js'],
    languageOptions: { globals: globals.serviceworker },
  },
  {
    files: ['packages/shared/src/**/*.ts'],
    languageOptions: { globals: { ...globals.node, ...globals.browser, ...globals.es2023 } },
  },
  {
    files: ['apps/desktop/e2e/**/*.{ts,mts}', 'apps/desktop/playwright.config.ts'],
    languageOptions: { globals: { ...globals.node, ...globals.es2023 } },
  },

  {
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
      'simple-import-sort': simpleImportSort,
    },
    rules: {
      // Never downgrade a rule to warn: baseline the existing sites of a new rule with `eslint
      // --suppress-rule`.
      ...reactHooks.configs.flat['recommended-latest'].rules,
      'react-hooks/exhaustive-deps': 'error',
      'react-hooks/no-deriving-state-in-effects': 'error',
      'react-hooks/capitalized-calls': 'error',
      // memo-dependencies stays off: it reports dependencies read inside try blocks or nested
      // callbacks as unnecessary, contradicting exhaustive-deps.
      'watchtower-effect/no-async-effect': 'error',
      'react-refresh/only-export-components': 'warn',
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
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    ...reactYouMightNotNeedAnEffect.configs.recommended,
    rules: Object.fromEntries(
      Object.keys(reactYouMightNotNeedAnEffect.configs.recommended.rules).map(rule => [rule, 'error']),
    ),
  },
  {
    // @eslint-react, cherry-picked: only rules eslint-plugin-react-hooks lacks.
    // Its presets reimplement rules-of-hooks, exhaustive-deps and the compiler rules and would
    // double-report, so none is spread here.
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
    // The root tsconfig.json has `files: []`, so the parser needs tsconfig.web.json. The virtual
    // probes of tests/lint-boundaries.test.ts exist in no program.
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
    // Has its own rule id, so suppressions stay per rule.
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
    // import-x is registered again under its own namespace: flat config keeps one option set per
    // rule, so reusing import-x/no-restricted-paths would replace the zones above.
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

  {
    files: [
      'apps/desktop/src/platform/electron/main/**/*.ts',
      'apps/server/src/**/*.ts',
      'apps/cli/src/**/*.ts',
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
      'simple-import-sort/imports': 'warn',
      'simple-import-sort/exports': 'warn',
      // Every empty catch is an intentional swallow (cache reads, mtime probes, best-effort
      // parses).
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    // Budgets only go down; lower them with `node scripts/lint/test-ratchets.mjs --write` after a
    // migration.
    files: ['{tests,packages/*/tests,packages/test-support/src,apps/*/tests}/**/*.ts'],
    plugins: { 'watchtower-tests': testRatchetPlugin },
    rules: testRatchetRules(),
  },
  {
    // The data plane has no view dependency (ADR 0023).
    files: [
      'apps/desktop/src/platform/**/*.ts',
      'apps/server/src/**/*.ts',
      'apps/cli/src/**/*.ts',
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
    files: ['packages/core/src/**/*.ts', 'packages/infrastructure/src/**/*.ts', 'apps/{server,cli}/src/**/*.ts'],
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
    // `allowTypeImports` keeps the IPC wire types; a value import from main would break the
    // sandbox.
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
    // Rows decode through `SqlSchema` and untyped input through the helpers, never an inline
    // `Schema.decodeUnknown*` (ADR 0053).
    files: ['packages/infrastructure/src/sqlite/**/*.ts'],
    ignores: SQL_SCHEMA_HELPERS,
    rules: { 'no-restricted-syntax': ['error', ...SQL_SCHEMA_SYNTAX_BANS] },
  },

  // Must stay last: it disables the stylistic rules that conflict with Prettier.
  prettierConfig,
)
