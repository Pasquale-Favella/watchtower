import type { HarnessSpec } from './types.js'

/**
 * The base `pi` CLI does not speak ACP (its `--mode rpc` is a proprietary dialect), so the bundled `pi-acp` adapter
 * translates. The adapter shells out to `pi`, which must therefore be on PATH.
 */
const pi: HarnessSpec = {
  kind: 'pi',
  displayName: 'Pi',
  commands: ['pi-acp'],
  bundled: {
    package: 'pi-acp',
    bin: 'pi-acp',
  },
  requires: ['pi'],
  scrubEnv: ['PI_API_KEY'],
  preference: 14,
  maintenance: { binary: 'pi', npmPackage: '@earendil-works/pi-coding-agent' },
  adapter: {
    kind: 'acp',
    acpConfig: {
      name: 'pi-acp',
      command: 'pi-acp',
      args: [],
    },
  },
}

export default pi
