import { isAbsolute } from 'node:path'

import type { Plugin } from 'esbuild'

/**
 * Unlike `packages: 'external'`, bundles the workspace's own packages, which ship as TypeScript
 * source.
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
