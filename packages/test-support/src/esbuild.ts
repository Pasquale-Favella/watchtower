import { isAbsolute } from 'node:path'

import type { Plugin } from 'esbuild'

/**
 * Stands in for esbuild's `packages: 'external'` when a test bundles a worker or an entry point: third-party
 * packages stay external and load from node_modules at run time, while the workspace's own packages, which ship as
 * TypeScript source, are bundled like the app build does.
 */
export const externalDependencies: Plugin = {
  name: 'watchtower:external-dependencies',
  setup(build) {
    build.onResolve({ filter: /^[^./]/ }, args => {
      if (args.kind === 'entry-point' || isAbsolute(args.path) || /^(?:@watchtower\/|@\/|node:)/.test(args.path)) {
        return undefined
      }
      return { path: args.path, external: true }
    })
  },
}
