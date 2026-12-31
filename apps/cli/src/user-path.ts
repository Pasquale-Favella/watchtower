import { delimiter } from 'node:path'

const isAddedByPnpm = (folder: string): boolean => /[\\/](node_modules[\\/]\.bin|node-gyp-bin)[\\/]?$/.test(folder)

/**
 * `pnpm cli` puts this repository's own tools first. Agents started with them would run Watchtower's copies of `codex`
 * or `eslint` instead of the user's.
 */
export const userPath = (path: string): string =>
  path
    .split(delimiter)
    .filter(folder => !isAddedByPnpm(folder))
    .join(delimiter)
