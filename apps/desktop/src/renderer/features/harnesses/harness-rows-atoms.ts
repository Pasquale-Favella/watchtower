import type { CoachHarnessRow } from '@watchtower/shared/schemas/agents'
import * as Atom from 'effect/reactivity/Atom'

/** Written from the app lifecycle; `null` until the first snapshot. */
export const harnessRowsAtom = Atom.keepAlive(Atom.make<readonly CoachHarnessRow[] | null>(null))
