import { readFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'

import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

/**
 * Lint boundary regression test for the process seams.
 *
 * `eslint.config.mjs` enforces the process seams — sandboxed renderer
 * (ADR 0005), db-worker data plane with no view dependency (ADR 0023) — with
 * `no-restricted-imports`/`no-restricted-globals`. A probe `import` must fail
 * `pnpm lint`; this test pins that contract so a future config edit can't
 * silently open the seam. Virtual file paths (no files are written): only the
 * path decides which config block applies.
 */

const eslint = new ESLint()

async function errorRules(code: string, file: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: resolve(file) })
  return result.messages.filter(message => message.severity === 2).map(message => String(message.ruleId))
}

const rendererProbe = 'apps/desktop/src/renderer/__boundary-probe.ts'
const rendererRoot = 'apps/desktop/src/renderer/app/renderer-root.tsx'
const mainProbe = 'apps/desktop/src/platform/electron/main/__boundary-probe.ts'
const preloadProbe = 'apps/desktop/src/platform/electron/preload/__boundary-probe.ts'
const deeplyNestedRendererProbe = 'apps/desktop/src/renderer/features/account/overview/__boundary-probe.ts'
const engineProbe = 'packages/core/src/application/queries/nested/__boundary-probe.ts'

/** The package specifier a workspace package exposes `target` under, when it lives in one. */
function packageImport(target: string): string[] {
  const match = /^packages\/([^/]+)\/src\/(.+)\.ts$/.exec(target)
  return match ? [`@watchtower/${match[1]}/${match[2]}`] : []
}

function sourceImport(file: string, target: string): string {
  const source = relative(dirname(resolve(file)), resolve(target)).replaceAll('\\', '/')
  return source.startsWith('.') ? source : './' + source
}

describe('engine dependency boundaries (ADR 0038)', () => {
  it('rejects desktop, renderer and preload dependencies, including types and resolved aliases', async () => {
    for (const target of [
      'apps/server/src/main-runtime.ts',
      'apps/desktop/src/platform/electron/main/index.ts',
      'packages/infrastructure/src/runtime/engine-runtime.ts',
      'apps/desktop/src/platform/electron/preload/rpc.ts',
      'apps/desktop/src/renderer/platform/lib/utils.ts',
    ]) {
      for (const source of [sourceImport(engineProbe, target), ...packageImport(target)]) {
        for (const qualifier of ['', 'type ']) {
          expect(
            await errorRules(
              `import ${qualifier}* as dependency from '${source}'\nexport { dependency }\n`,
              engineProbe,
            ),
          ).toContain('import-x/no-restricted-paths')
        }
      }
    }
    // The desktop app is no dependency of the engine packages, so even its package name is out of reach.
    expect(
      await errorRules(
        "import * as dependency from 'watchtower-desktop/src/renderer/platform/lib/utils'\nexport { dependency }\n",
        engineProbe,
      ),
    ).toContain('import-x/no-extraneous-dependencies')
  })

  it('limits each package to the dependencies its package.json declares', async () => {
    // Core does not depend on the infrastructure package, and infrastructure does not depend on React.
    expect(
      await errorRules(
        "import * as dependency from '@watchtower/infrastructure/runtime/engine-runtime'\nexport { dependency }\n",
        engineProbe,
      ),
    ).toContain('import-x/no-extraneous-dependencies')
    expect(
      await errorRules(
        "import * as dependency from 'pdfjs-dist'\nexport { dependency }\n",
        'packages/infrastructure/src/process/__boundary-probe.ts',
      ),
    ).toContain('import-x/no-extraneous-dependencies')
    expect(
      await errorRules("import * as dependency from 'pdfjs-dist'\nexport { dependency }\n", rendererProbe),
    ).not.toContain('import-x/no-extraneous-dependencies')
  })

  it('rejects Electron and React dependencies even when only their types are imported', async () => {
    for (const source of [
      'electron',
      'electron/main',
      'electron-updater',
      'react',
      'react/jsx-runtime',
      'react-dom/client',
      '@effect/atom-react',
    ]) {
      for (const qualifier of ['', 'type ']) {
        expect(
          await errorRules(`import ${qualifier}* as dependency from '${source}'\nexport { dependency }\n`, engineProbe),
        ).toContain('no-restricted-imports')
      }
    }
  })

  it('keeps engine implementations out of renderer, preload and shared contracts', async () => {
    for (const probe of [rendererProbe, preloadProbe, 'packages/shared/src/__boundary-probe.ts']) {
      expect(
        await errorRules(
          `import type { EngineRuntime } from '${sourceImport(probe, 'packages/infrastructure/src/runtime/engine-runtime.ts')}'\nexport type Probe = EngineRuntime\n`,
          probe,
        ),
      ).toContain('import-x/no-restricted-paths')
    }
  })

  it('allows Node and shared contracts in the engine, and engine queries in desktop adapters', async () => {
    expect(
      await errorRules("import { readFileSync } from 'node:fs'\nexport const probe = readFileSync\n", engineProbe),
    ).toEqual([])
    expect(
      await errorRules(
        `import type { OverviewScope } from '${sourceImport(engineProbe, 'packages/shared/src/schemas/overview.ts')}'\nexport type Probe = OverviewScope\n`,
        engineProbe,
      ),
    ).toEqual([])
    expect(
      await errorRules(
        `import { openEngineRuntime } from '${sourceImport(mainProbe, 'packages/infrastructure/src/runtime/engine-runtime.ts')}'\nexport const probe = openEngineRuntime\n`,
        mainProbe,
      ),
    ).toEqual([])
  })
})

describe('source-root aliases', () => {
  it('allows aliases in every application layer', async () => {
    for (const [file, source] of [
      [engineProbe, '@watchtower/core/ports/process'],
      ['packages/infrastructure/src/process/__boundary-probe.ts', '@watchtower/core/ports/process'],
      [mainProbe, '@watchtower/infrastructure/runtime/engine-runtime'],
      [preloadProbe, '@watchtower/shared/schemas/ipc'],
      [rendererProbe, '@watchtower/shared/schemas/ipc'],
      ['packages/shared/src/__boundary-probe.ts', '@watchtower/shared/schemas/overview'],
    ]) {
      expect(await errorRules(`import * as dependency from '${source}'\nexport { dependency }\n`, file)).toEqual([])
    }
  })
})

describe('process boundaries (ADR 0005 / ADR 0023)', () => {
  it('requires renderer components to consume store hooks instead of atoms and query plumbing', async () => {
    const component = 'apps/desktop/src/renderer/features/overview/__boundary-probe.tsx'
    for (const source of [
      '@/renderer/platform/atoms/scope-atoms',
      '../settings/capability-atoms',
      '@/renderer/platform/hooks/use-remote-query',
    ]) {
      expect(await errorRules(`import * as state from '${source}'\nexport const probe = state\n`, component)).toContain(
        'import-x/no-restricted-paths',
      )
    }
    for (const source of ['@effect/atom-react', 'effect/reactivity/Atom']) {
      expect(await errorRules(`import * as state from '${source}'\nexport const probe = state\n`, component)).toContain(
        'no-restricted-syntax',
      )
    }
    expect(
      await errorRules(
        "import { useOverviewStore } from './use-overview-store'\nexport const probe = useOverviewStore\n",
        component,
      ),
    ).not.toContain('import-x/no-restricted-paths')
    expect(
      await errorRules(
        "import { useAtomValue } from '@effect/atom-react'\nexport const probe = useAtomValue\n",
        'apps/desktop/src/renderer/features/overview/__boundary-probe.ts',
      ),
    ).not.toContain('no-restricted-syntax')
    expect(
      // A real file is linted with its own text: type-aware rules parse it from the
      // program on disk, so a different in-memory text would not match the AST.
      await errorRules(readFileSync(resolve(rendererRoot), 'utf8'), rendererRoot),
    ).not.toContain('no-restricted-syntax')
  })
  it('rejects React 18 component APIs and render-time atom construction', async () => {
    const component = 'apps/desktop/src/renderer/features/overview/__boundary-probe.tsx'
    const hook = 'apps/desktop/src/renderer/features/overview/__boundary-probe.ts'
    expect(
      await errorRules(
        "import { forwardRef } from 'react'\nexport const Probe = forwardRef<HTMLDivElement>((_props, ref) => <div ref={ref} />)\n",
        component,
      ),
    ).toContain('no-restricted-syntax')
    expect(
      await errorRules(
        "import type * as React from 'react'\nexport const Probe: React.FC = () => <div />\n",
        component,
      ),
    ).toContain('no-restricted-syntax')
    expect(
      await errorRules(
        "import * as Atom from 'effect/reactivity/Atom'\nexport function useProbe() {\n  return Atom.make(0)\n}\n",
        hook,
      ),
    ).toContain('no-restricted-syntax')
    expect(
      await errorRules("import * as Atom from 'effect/reactivity/Atom'\nexport const probeAtom = Atom.make(0)\n", hook),
    ).toEqual([])
    expect(
      await errorRules(
        "import * as AtomRegistry from 'effect/reactivity/AtomRegistry'\nexport const registry = AtomRegistry.make()\n",
        rendererProbe,
      ),
    ).toContain('no-restricted-syntax')
  })

  it('keeps effects out of components and async work out of effects', async () => {
    const component = 'apps/desktop/src/renderer/features/overview/__boundary-probe.tsx'
    for (const code of [
      "import { useEffect } from 'react'\nexport function Probe() {\n  useEffect(() => {}, [])\n  return null\n}\n",
      "import * as React from 'react'\nexport function Probe() {\n  React.useLayoutEffect(() => {}, [])\n  return null\n}\n",
    ]) {
      expect(await errorRules(code, component)).toContain('watchtower-effect/no-effect-in-component')
    }
    expect(
      await errorRules(
        "import { useEffect } from 'react'\nexport function useProbe(id: string) {\n  useEffect(() => {\n    document.title = id\n  }, [id])\n}\n",
        'apps/desktop/src/renderer/features/overview/use-probe/__boundary-probe.ts',
      ),
    ).toEqual([])
    expect(
      await errorRules(
        "import { useEffect } from 'react'\nexport function useProbe(load: () => Promise<string>) {\n  useEffect(() => {\n    void load().then(value => {\n      document.title = value\n    })\n  }, [load])\n}\n",
        'apps/desktop/src/renderer/features/overview/use-probe/__boundary-probe.ts',
      ),
    ).toContain('watchtower-effect/no-async-effect')
  })

  it('bans <Ctx.Provider> outside the vendored ui primitives', async () => {
    const code =
      "import { createContext } from 'react'\nconst Ctx = createContext(0)\nexport function Probe() {\n  return <Ctx.Provider value={1} />\n}\n"
    expect(await errorRules(code, 'apps/desktop/src/renderer/features/overview/__boundary-probe.tsx')).toContain(
      'no-restricted-syntax',
    )
    expect(await errorRules(code, 'apps/desktop/src/renderer/components/ui/__boundary-probe.tsx')).not.toContain(
      'no-restricted-syntax',
    )
  })

  it('layers the renderer and reaches other features only through public.ts', async () => {
    const rule = 'renderer-boundaries/no-restricted-paths'
    const probe = (source: string) => `import * as dependency from '${source}'\nexport const probe = dependency\n`
    const feature = 'apps/desktop/src/renderer/features/overview/__boundary-probe.ts'
    expect(await errorRules(probe('@/renderer/features/workspace/hooks'), feature)).toContain(rule)
    expect(await errorRules(probe('../workspace/connections/connection-hooks'), feature)).toContain(rule)
    expect(await errorRules(probe('@/renderer/features/workspace/public'), feature)).not.toContain(rule)
    expect(await errorRules(probe('./lib'), feature)).not.toContain(rule)
    expect(await errorRules(probe('@/renderer/app/renderer-root'), feature)).toContain(rule)
    expect(
      await errorRules(
        probe('@/renderer/features/workspace/public'),
        'apps/desktop/src/renderer/platform/__boundary-probe.ts',
      ),
    ).toContain(rule)
    expect(
      await errorRules(
        probe('@/renderer/app/renderer-root'),
        'apps/desktop/src/renderer/components/blocks/__boundary-probe.ts',
      ),
    ).toContain(rule)
    expect(
      await errorRules(probe('@/renderer/features/overview/lib'), 'apps/desktop/src/renderer/orb/__boundary-probe.ts'),
    ).toContain(rule)
    expect(
      await errorRules(
        probe('@/renderer/features/overview/public'),
        'apps/desktop/src/renderer/orb/__boundary-probe.ts',
      ),
    ).not.toContain(rule)
  })

  it('rejects react-hooks disables and disables without a reason', async () => {
    expect(
      await errorRules(
        "import { useEffect } from 'react'\nexport function useProbe(id: string) {\n  // eslint-disable-next-line react-hooks/exhaustive-deps -- run once\n  useEffect(() => {\n    document.title = id\n  }, [])\n}\n",
        'apps/desktop/src/renderer/features/overview/use-probe/__boundary-probe.ts',
      ),
    ).toContain('@eslint-community/eslint-comments/no-restricted-disable')
    expect(
      await errorRules('// eslint-disable-next-line no-control-regex\nexport const probe = /\\x00/\n', engineProbe),
    ).toContain('@eslint-community/eslint-comments/require-description')
    expect(
      await errorRules(
        '// eslint-disable-next-line no-control-regex -- matches the NUL byte in a sentinel\nexport const probe = /\\x00/\n',
        engineProbe,
      ),
    ).toEqual([])
  })

  it('rejects Electron imports in the renderer', async () => {
    const rules = await errorRules(
      `import { ipcRenderer } from 'electron'\nexport const probe = typeof ipcRenderer\n`,
      rendererProbe,
    )
    expect(rules).toContain('no-restricted-imports')
  })

  it('rejects Node imports in the renderer, bare and prefixed', async () => {
    for (const source of ['node:fs', 'fs', 'fs/promises', 'stream', 'stream/web', 'node:path', 'buffer']) {
      const rules = await errorRules(
        `import { join } from '${source}'\nexport const probe = typeof join\n`,
        rendererProbe,
      )
      expect(rules).toContain('no-restricted-imports')
    }
  })

  it('rejects main/preload source imports from the renderer', async () => {
    const rules = await errorRules(
      `import type { DesktopRuntime } from '../platform/electron/main/index.js'\nexport type Probe = DesktopRuntime\n`,
      rendererProbe,
    )
    expect(rules).toContain('import-x/no-restricted-paths')
  })

  it('rejects resolved aliases and deep relative imports across process boundaries', async () => {
    const aliasRules = await errorRules(
      `import { launchServer } from '@/renderer/../platform/electron/main/server/server-process.js'\nexport const probe = launchServer\n`,
      deeplyNestedRendererProbe,
    )
    expect(aliasRules).toContain('import-x/no-restricted-paths')

    const deepRules = await errorRules(
      `import { launchServer } from '../../../../platform/electron/main/server/server-process.js'\nexport const probe = launchServer\n`,
      deeplyNestedRendererProbe,
    )
    expect(deepRules).toContain('import-x/no-restricted-paths')
  })

  it('rejects renderer imports and DOM globals in main', async () => {
    const importRules = await errorRules(
      `import { localDateKey } from '../../../renderer/platform/lib/utils.js'\nexport const probe = localDateKey\n`,
      mainProbe,
    )
    expect(importRules).toContain('import-x/no-restricted-paths')
    const globalRules = await errorRules(`export const width = window.innerWidth\n`, mainProbe)
    expect(globalRules).toContain('no-restricted-globals')
  })

  it('allows preload shared type imports but rejects value imports from main', async () => {
    const typeRules = await errorRules(
      `import type { MainRuntime } from '../../shared/schemas/overview.js'\nexport type Probe = MainRuntime\n`,
      preloadProbe,
    )
    expect(typeRules).not.toContain('no-restricted-imports')
    const valueRules = await errorRules(
      `import { makeMainRuntime } from '../main/main-runtime.js'\nexport const probe = typeof makeMainRuntime\n`,
      preloadProbe,
    )
    expect(valueRules).toContain('no-restricted-imports')
  })

  it('allows shared imports from the renderer', async () => {
    const rules = await errorRules(
      `import * as Schema from 'effect/Schema'\nexport const probe = Schema.String\n`,
      rendererProbe,
    )
    expect(rules).not.toContain('no-restricted-imports')
    const streamRules = await errorRules(
      `import * as Stream from 'effect/Stream'\nexport const probe = Stream.empty\n`,
      rendererProbe,
    )
    expect(streamRules).not.toContain('no-restricted-imports')
  })

  it('allows a preload type import from main and rejects its value import at arbitrary depth', async () => {
    const deepPreloadProbe = 'apps/desktop/src/platform/electron/preload/nested/contracts/__boundary-probe.ts'
    const typeRules = await errorRules(
      `import type { MainRuntime } from '../../../main/main-runtime.js'\nexport type Probe = MainRuntime\n`,
      deepPreloadProbe,
    )
    expect(typeRules).not.toContain('no-restricted-imports')
    const valueRules = await errorRules(
      `import { makeMainRuntime } from '../../../main/main-runtime.js'\nexport const probe = typeof makeMainRuntime\n`,
      deepPreloadProbe,
    )
    expect(valueRules).toContain('no-restricted-imports')
  })
})

describe('typed SQL access in owned SQLite stores (ADR 0053)', () => {
  const inlineDecode = `import * as Schema from 'effect/Schema'\nexport const probe = Schema.decodeUnknownEffect(Schema.String)\n`
  const importedDecode = `import { decodeUnknownSync } from 'effect/Schema'\nexport const probe = decodeUnknownSync\n`

  it('rejects inline Schema.decodeUnknown* in a migrated or new store module', async () => {
    for (const file of [
      'packages/infrastructure/src/sqlite/workspace/__boundary-probe.ts',
      'packages/infrastructure/src/sqlite/workspace/coach-chats.ts',
      'packages/infrastructure/src/sqlite/workspace/tasks.ts',
      'packages/infrastructure/src/sqlite/__boundary-probe.ts',
    ]) {
      expect(await errorRules(inlineDecode, file)).toContain('no-restricted-syntax')
      expect(await errorRules(importedDecode, file)).toContain('no-restricted-syntax')
    }
  })

  it('exempts the helper homes and code outside the owned stores', async () => {
    for (const file of [
      'packages/infrastructure/src/sqlite/sql-schema-support.ts',
      'packages/infrastructure/src/sqlite/workspace/store-support.ts',
      'packages/infrastructure/src/provider-adapters/__boundary-probe.ts',
    ]) {
      expect(await errorRules(inlineDecode, file)).not.toContain('no-restricted-syntax')
    }
  })
})
