import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as Command from 'effect/cli/Command'
import * as Effect from 'effect/Effect'
import * as Stdio from 'effect/Stdio'

import { cli } from './command.js'
import { CliFailure } from './failure.js'
import { remoteInvocation, runRemote } from './remote.js'
import { printActivity } from './run-output.js'
import { CLI_VERSION } from './version.js'

const program = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  const remote = remoteInvocation(yield* stdio.args)
  if (remote) return yield* runRemote(remote)
  yield* Command.run(cli, { version: CLI_VERSION })
})

program.pipe(
  Effect.catchTags({
    // Their messages are fixed texts, safe to show.
    WorkspaceRpcError: error => Effect.fail(CliFailure.failed(error.message)),
    RpcClientError: () => Effect.fail(CliFailure.failed('The connection to the server was lost.')),
  }),
  Effect.tapErrorTag('CliFailure', error => printActivity(error.message)),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
)
