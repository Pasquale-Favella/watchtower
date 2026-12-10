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
 * `npm run lint`; this test pins that contract so a future config edit can't
 * silently open the seam. Virtual file paths (no files are written): only the
 * path decides which config block applies.
 */

const eslint = new ESLint()

async function errorRules(code: string, file: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: resolve(file) })
  return result.messages.filter(message => message.severity === 2).map(message => String(message.ruleId))
}

const rendererProbe = 'src/renderer/__boundary-probe.ts'
const rendererRoot = 'src/renderer/app/renderer-root.tsx'
const mainProbe = 'src/platform/electron/main/__boundary-probe.ts'
const preloadProbe = 'src/platform/electron/preload/__boundary-probe.ts'
const deeplyNestedRendererProbe = 'src/renderer/features/account/overview/__boundary-probe.ts'
const engineProbe = 'src/core/application/queries/nested/__boundary-probe.ts'

function sourceImport(file: string, target: string): string {
  const source = relative(dirname(resolve(file)), resolve(target)).replaceAll('\\', '/')
  return source.startsWith('.') ? source : './' + source
}

describe('engine dependency boundaries (ADR 0038)', () => {
  it('rejects desktop, renderer and preload dependencies, including types and resolved aliases', async () => {
    for (const target of [
      'src/platform/electron/main/main-runtime.ts',
      'src/infrastructure/runtime/engine-runtime.ts',
      'src/platform/electron/preload/rpc.ts',
      'src/renderer/platform/lib/utils.ts',
    ]) {
      for (const source of [sourceImport(engineProbe, target), `@/${target.slice(4)}`]) {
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
    expect(
      await errorRules(
        "import * as dependency from '@/renderer/platform/lib/utils'\nexport { dependency }\n",
        engineProbe,
      ),
    ).toContain('import-x/no-restricted-paths')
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
    for (const probe of [rendererProbe, preloadProbe, 'src/shared/__boundary-probe.ts']) {
      expect(
        await errorRules(
          `import type { EngineRuntime } from '${sourceImport(probe, 'src/infrastructure/runtime/engine-runtime.ts')}'\nexport type Probe = EngineRuntime\n`,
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
        `import type { OverviewScope } from '${sourceImport(engineProbe, 'src/shared/schemas/overview.ts')}'\nexport type Probe = OverviewScope\n`,
        engineProbe,
      ),
    ).toEqual([])
    expect(
      await errorRules(
        `import { openEngineRuntime } from '${sourceImport(mainProbe, 'src/infrastructure/runtime/engine-runtime.ts')}'\nexport const probe = openEngineRuntime\n`,
        mainProbe,
      ),
    ).toEqual([])
  })
})

describe('source-root aliases', () => {
  it('allows aliases in every application layer', async () => {
    for (const [file, source] of [
      [engineProbe, '@/core/ports/process.js'],
      ['src/infrastructure/process/__boundary-probe.ts', '@/core/ports/process.js'],
      [mainProbe, '@/infrastructure/runtime/engine-runtime.js'],
      [preloadProbe, '@/shared/schemas/ipc.js'],
      [rendererProbe, '@/shared/schemas/ipc.js'],
      ['src/shared/__boundary-probe.ts', '@/shared/schemas/overview.js'],
    ]) {
      expect(await errorRules(`import * as dependency from '${source}'\nexport { dependency }\n`, file)).toEqual([])
    }
  })
})

describe('process boundaries (ADR 0005 / ADR 0023)', () => {
  it('requires renderer components to consume store hooks instead of atoms and query plumbing', async () => {
    const component = 'src/renderer/features/overview/__boundary-probe.tsx'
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
        'src/renderer/features/overview/__boundary-probe.ts',
      ),
    ).not.toContain('no-restricted-syntax')
    expect(
      // A real file is linted with its own text: type-aware rules parse it from the
      // program on disk, so a different in-memory text would not match the AST.
      await errorRules(readFileSync(resolve(rendererRoot), 'utf8'), rendererRoot),
    ).not.toContain('no-restricted-syntax')
  })
  it('rejects React 18 component APIs and render-time atom construction', async () => {
    const component = 'src/renderer/features/overview/__boundary-probe.tsx'
    const hook = 'src/renderer/features/overview/__boundary-probe.ts'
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
    const component = 'src/renderer/features/overview/__boundary-probe.tsx'
    for (const code of [
      "import { useEffect } from 'react'\nexport function Probe() {\n  useEffect(() => {}, [])\n  return null\n}\n",
      "import * as React from 'react'\nexport function Probe() {\n  React.useLayoutEffect(() => {}, [])\n  return null\n}\n",
    ]) {
      expect(await errorRules(code, component)).toContain('watchtower-effect/no-effect-in-component')
    }
    expect(
      await errorRules(
        "import { useEffect } from 'react'\nexport function useProbe(id: string) {\n  useEffect(() => {\n    document.title = id\n  }, [id])\n}\n",
        'src/renderer/features/overview/use-probe/__boundary-probe.ts',
      ),
    ).toEqual([])
    expect(
      await errorRules(
        "import { useEffect } from 'react'\nexport function useProbe(load: () => Promise<string>) {\n  useEffect(() => {\n    void load().then(value => {\n      document.title = value\n    })\n  }, [load])\n}\n",
        'src/renderer/features/overview/use-probe/__boundary-probe.ts',
      ),
    ).toContain('watchtower-effect/no-async-effect')
  })

  it('bans <Ctx.Provider> outside the vendored ui primitives', async () => {
    const code =
      "import { createContext } from 'react'\nconst Ctx = createContext(0)\nexport function Probe() {\n  return <Ctx.Provider value={1} />\n}\n"
    expect(await errorRules(code, 'src/renderer/features/overview/__boundary-probe.tsx')).toContain(
      'no-restricted-syntax',
    )
    expect(await errorRules(code, 'src/renderer/components/ui/__boundary-probe.tsx')).not.toContain(
      'no-restricted-syntax',
    )
  })

  it('layers the renderer and reaches other features only through public.ts', async () => {
    const rule = 'renderer-boundaries/no-restricted-paths'
    const probe = (source: string) => `import * as dependency from '${source}'\nexport const probe = dependency\n`
    const feature = 'src/renderer/features/overview/__boundary-probe.ts'
    expect(await errorRules(probe('@/renderer/features/workspace/hooks'), feature)).toContain(rule)
    expect(await errorRules(probe('../workspace/connections/connection-hooks'), feature)).toContain(rule)
    expect(await errorRules(probe('@/renderer/features/workspace/public'), feature)).not.toContain(rule)
    expect(await errorRules(probe('./lib'), feature)).not.toContain(rule)
    expect(await errorRules(probe('@/renderer/app/renderer-root'), feature)).toContain(rule)
    expect(
      await errorRules(probe('@/renderer/features/workspace/public'), 'src/renderer/platform/__boundary-probe.ts'),
    ).toContain(rule)
    expect(
      await errorRules(probe('@/renderer/app/renderer-root'), 'src/renderer/components/blocks/__boundary-probe.ts'),
    ).toContain(rule)
    expect(
      await errorRules(probe('@/renderer/features/overview/lib'), 'src/renderer/orb/__boundary-probe.ts'),
    ).toContain(rule)
    expect(
      await errorRules(probe('@/renderer/features/overview/public'), 'src/renderer/orb/__boundary-probe.ts'),
    ).not.toContain(rule)
  })

  it('rejects react-hooks disables and disables without a reason', async () => {
    expect(
      await errorRules(
        "import { useEffect } from 'react'\nexport function useProbe(id: string) {\n  // eslint-disable-next-line react-hooks/exhaustive-deps -- run once\n  useEffect(() => {\n    document.title = id\n  }, [])\n}\n",
        'src/renderer/features/overview/use-probe/__boundary-probe.ts',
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
      `import type { MainRuntime } from '../platform/electron/main/main-runtime.js'\nexport type Probe = MainRuntime\n`,
      rendererProbe,
    )
    expect(rules).toContain('import-x/no-restricted-paths')
  })

  it('rejects resolved aliases and deep relative imports across process boundaries', async () => {
    const aliasRules = await errorRules(
      `import { makeMainRuntime } from '@/renderer/../platform/electron/main/main-runtime.js'\nexport const probe = makeMainRuntime\n`,
      deeplyNestedRendererProbe,
    )
    expect(aliasRules).toContain('import-x/no-restricted-paths')

    const deepRules = await errorRules(
      `import { makeMainRuntime } from '../../../../platform/electron/main/main-runtime.js'\nexport const probe = makeMainRuntime\n`,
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
    const deepPreloadProbe = 'src/platform/electron/preload/nested/contracts/__boundary-probe.ts'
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
      'src/infrastructure/sqlite/workspace/__boundary-probe.ts',
      'src/infrastructure/sqlite/workspace/coach-chats.ts',
      'src/infrastructure/sqlite/workspace/tasks.ts',
      'src/infrastructure/sqlite/__boundary-probe.ts',
    ]) {
      expect(await errorRules(inlineDecode, file)).toContain('no-restricted-syntax')
      expect(await errorRules(importedDecode, file)).toContain('no-restricted-syntax')
    }
  })

  it('exempts the helper homes, the pending modules and code outside the owned stores', async () => {
    for (const file of [
      'src/infrastructure/sqlite/sql-schema-support.ts',
      'src/infrastructure/sqlite/workspace/store-support.ts',
      'src/infrastructure/sqlite/workspace/worker-recovery.ts',
      'src/infrastructure/provider-adapters/__boundary-probe.ts',
    ]) {
      expect(await errorRules(inlineDecode, file)).not.toContain('no-restricted-syntax')
    }
  })
})
