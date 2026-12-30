import { RegistryContext, useAtomValue } from '@effect/atom-react'
import { useContext } from 'react'

import type { IsolatedCommand } from '../atoms/rpc-command.js'
import type { RpcQuerySlot } from '../atoms/rpc-query.js'
import { reportOperation } from '../lib/error-toast.js'
import { remoteErrorOf } from './use-remote-query.js'

/** Runs a command, shows its failure as a toast titled `failure`, and then reads `queries` again. */
export function useReportedCommand<Arg, Value>(
  command: IsolatedCommand<Arg, Value>,
  name: string,
  failure: string,
  ...queries: ReadonlyArray<Pick<RpcQuerySlot<never, unknown, unknown>, 'refreshAtom'>>
) {
  const registry = useContext(RegistryContext)
  const running = useAtomValue(command.inFlightAtom) > 0
  /** `target` names what the command acts on, so a retry replaces only its own failure. */
  const run = (target: string, arg: Arg): Promise<boolean> =>
    reportOperation(
      `${name}:${target}`,
      failure,
      command.run(registry, arg).finally(() => {
        for (const query of queries) registry.set(query.refreshAtom, undefined)
      }),
      cause => remoteErrorOf(cause).message,
    )
  return { run, running }
}
