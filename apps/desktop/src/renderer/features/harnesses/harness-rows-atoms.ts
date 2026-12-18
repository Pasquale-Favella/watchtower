import type { CoachHarnessRow } from '@watchtower/shared/schemas/agents'
import * as Atom from 'effect/reactivity/Atom'

/**
 * The lifecycle `harnesses` channel: detected Harness rows (status, auth, version, binary path in use). Written from
 * the app lifecycle snapshot and `HarnessesChanged` events; `null` until the first snapshot arrives.
 */
export const harnessRowsAtom = Atom.keepAlive(Atom.make<readonly CoachHarnessRow[] | null>(null))
