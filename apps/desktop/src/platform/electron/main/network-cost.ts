import { CommandRunner } from '@watchtower/core/ports/process'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

/** Whether the machine's internet connection is metered, so large downloads can wait for the user. */
export class NetworkCost extends Context.Service<
  NetworkCost,
  {
    /** Asks the operating system now. False when it cannot tell. */
    readonly metered: Effect.Effect<boolean>
  }
>()('watchtower/main/NetworkCost') {}

interface CostQuery {
  readonly command: string
  readonly args: readonly string[]
  /** Matches the output of a metered connection. */
  readonly metered: RegExp
}

const QUERY_TIMEOUT_MS = 10_000

const queries: Partial<Record<NodeJS.Platform, CostQuery>> = {
  win32: {
    command: 'powershell.exe',
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      [
        "$ErrorActionPreference = 'Stop'",
        '$network = [Windows.Networking.Connectivity.NetworkInformation, Windows.Networking.Connectivity, ContentType = WindowsRuntime]',
        '$cost = $network::GetInternetConnectionProfile().GetConnectionCost()',
        "if ($cost.Roaming) { 'Roaming' } else { [string]$cost.NetworkCostType }",
      ].join('; '),
    ],
    metered: /^(Fixed|Variable|Roaming)$/,
  },
  linux: {
    command: 'busctl',
    args: [
      '--system',
      'get-property',
      'org.freedesktop.NetworkManager',
      '/org/freedesktop/NetworkManager',
      'org.freedesktop.NetworkManager',
      'Metered',
    ],
    // NMMetered: 1 is yes, 3 is a guessed yes.
    metered: /^u [13]$/,
  },
}

export const NetworkCostLive = (platform: NodeJS.Platform): Layer.Layer<NetworkCost, never, CommandRunner> =>
  Layer.effect(
    NetworkCost,
    Effect.map(CommandRunner, runner => {
      const query = queries[platform]
      return NetworkCost.of({
        metered: query
          ? runner.run(query.command, query.args, { timeoutMs: QUERY_TIMEOUT_MS }).pipe(
              Effect.map(result => result.exitCode === 0 && query.metered.test(result.stdout.trim())),
              Effect.orElseSucceed(() => false),
              Effect.withSpan('NetworkCost.metered'),
            )
          : Effect.succeed(false),
      })
    }),
  )
