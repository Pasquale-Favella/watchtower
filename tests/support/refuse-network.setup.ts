// Vitest setup file that refuses outbound network connections in every test
// file (./network-guard.ts). tests/support/effect.ts enables the same guard per
// file; listing this file in vitest.config.ts `setupFiles` enables it for all.
import { refuseNetwork } from './network-guard.js'

refuseNetwork()
