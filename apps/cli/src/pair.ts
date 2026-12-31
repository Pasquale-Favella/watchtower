import { PAIR_PATH, PREFERRED_PORT } from '@watchtower/shared/rpc/web'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as ChildProcess from 'effect/process/ChildProcess'
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'
import * as Schema from 'effect/Schema'
import { renderUnicodeCompact } from 'uqr'

import { CliFailure } from './failure.js'
import { printLine } from './terminal.js'
import { readEndpoint, WorkspaceClient } from './workspace-client.js'

const tailscaleStatusSchema = Schema.Struct({
  BackendState: Schema.String,
  Self: Schema.Struct({ DNSName: Schema.String }),
})
const decodeTailscaleStatus = Schema.decodeUnknownEffect(Schema.fromJsonString(tailscaleStatusSchema))

const tailscale = (...args: string[]) =>
  Effect.flatMap(ChildProcessSpawner.ChildProcessSpawner, spawner =>
    spawner.string(ChildProcess.make('tailscale', args, { stdin: 'ignore', stderr: 'ignore' })),
  )

/** This machine's private HTTPS name, and whether Tailscale already forwards it to the server. */
const tailscaleAddress = Effect.fnUntraced(
  function* (port: number) {
    const status = yield* Effect.flatMap(tailscale('status', '--json'), decodeTailscaleStatus)
    if (status.BackendState !== 'Running' || status.Self.DNSName === '') return Option.none()
    const forwards = yield* tailscale('serve', 'status', '--json').pipe(Effect.orElseSucceed(() => ''))
    return Option.some({
      origin: `https://${status.Self.DNSName.replace(/\.$/, '')}`,
      isForwarded: forwards.includes(`http://127.0.0.1:${port}"`),
    })
  },
  Effect.catch(() => Effect.succeedNone),
)

const isServingBrowsers = (port: number) =>
  Effect.tryPromise(signal => fetch(`http://127.0.0.1:${port}/pair.js`, { signal })).pipe(
    Effect.map(response => response.ok),
    Effect.orElseSucceed(() => false),
  )

export const pair = Effect.fn('Pair.run')(function* (dataDir: string) {
  const { port } = yield* readEndpoint(dataDir)
  if (!(yield* isServingBrowsers(port)))
    return yield* CliFailure.failed(
      port === PREFERRED_PORT
        ? 'This server has no interface for browsers. In the Watchtower folder run "pnpm build", then start the server again.'
        : `This server does not serve browsers. Another program may use port ${PREFERRED_PORT}: stop it, or start the server with --port. If the interface is missing, run "pnpm build" in the Watchtower folder.`,
    )
  const address = yield* tailscaleAddress(port)
  const client = yield* WorkspaceClient
  const { code } = yield* client['browsers:pair']()
  const link = (origin: string) => `${origin}${PAIR_PATH}#${code}`

  yield* printLine(`Code: ${code.slice(0, 4)}-${code.slice(4)}  (works once, for 10 minutes)`)
  yield* printLine(`On this computer: ${link(`http://127.0.0.1:${port}`)}`)
  if (Option.isNone(address))
    return yield* printLine(
      `On a phone: a browser needs HTTPS. Tailscale gives this machine a private address: install it here and on the phone, sign in on both, then run this command again.`,
    )
  const { origin, isForwarded } = address.value
  if (!isForwarded) yield* printLine(`Once, to let your own devices in: tailscale serve --bg ${port}`)
  yield* printLine(`On a phone with Tailscale: ${link(origin)}`)
  yield* printLine(renderUnicodeCompact(link(origin)))
})
