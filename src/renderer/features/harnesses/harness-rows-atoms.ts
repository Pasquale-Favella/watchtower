import * as Atom from 'effect/reactivity/Atom'

import type { CoachHarnessRow } from '@/shared/schemas/agents.js'

/**
 * The lifecycle `harnesses` channel: detected Harness rows (status, auth, version, binary path in use). Written from
 * the app lifecycle snapshot and `HarnessesChanged` events; `null` until the first snapshot arrives.
 */
export const harnessRowsAtom = Atom.keepAlive(Atom.make<readonly CoachHarnessRow[] | null>(null))
