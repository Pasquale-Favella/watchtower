import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { receivedOverSsh } from '@watchtower/shared/rpc/ssh-command'
import * as Command from 'effect/cli/Command'
import * as ConfigProvider from 'effect/ConfigProvider'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Stdio from 'effect/Stdio'

import { cli } from './command.js'
import { SSH_NAME_VARIABLE } from './command-name.js'
import { CliFailure } from './failure.js'
import { remoteInvocation, runRemote } from './remote.js'
import { printActivity } from './terminal.js'
import { CLI_VERSION } from './version.js'

const runArguments = Effect.fnUntraced(function* (args: readonly string[]) {
  const remote = remoteInvocation(args)
  if (remote) return yield* runRemote(remote)
  yield* Command.runWith(cli, { version: CLI_VERSION })(args)
})

const program = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  const typed = yield* stdio.args
  const received = yield* receivedOverSsh(typed)
  if (Option.isNone(received)) return yield* runArguments(typed)
  const { host, args } = received.value
  yield* runArguments(args).pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnv({ env: { ...process.env, [SSH_NAME_VARIABLE]: host } }),
    ),
  )
})

program.pipe(
  Effect.catchTags({
    // Their messages are fixed texts, safe to show.
    WorkspaceRpcError: error => Effect.fail(CliFailure.failed(error.message)),
    SchemaError: () => Effect.fail(CliFailure.failed('The other machine sent a command this version cannot read.')),
    RpcClientError: () => Effect.fail(CliFailure.failed('The connection to the server was lost.')),
  }),
  Effect.tapErrorTag('CliFailure', error => printActivity(error.message)),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
)
