import * as Effect from 'effect/Effect'

import { ApplicationClient } from '../lib/application-rpc.js'
import { isolatedCommand } from './rpc-command.js'

type ApplicationCall<Arg, Value, Failure> = (
  rpc: Effect.Success<typeof ApplicationClient>,
  arg: Arg,
) => Effect.Effect<Value, Failure>

/** `ApplicationClient.mutation` is one shared atom per tag, so a second run would start from the first one's result. */
export const applicationCommand = <Arg, Value, Failure>(call: ApplicationCall<Arg, Value, Failure>) =>
  isolatedCommand(() =>
    ApplicationClient.runtime.fn<Arg>()(arg => Effect.flatMap(ApplicationClient, rpc => call(rpc, arg))),
  )
