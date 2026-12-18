import { AgentDriver } from '@watchtower/core/ports/agent-driver'
import { AgentDriverRegistry } from '@watchtower/core/ports/agent-driver-registry'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { layerAcpAgentDriver } from './acp/driver.js'
import { ClaudeAgentDriverLive, defaultClaudeSdk, makeClaudeAgentDriver } from './claude/driver.js'
import { makeCodexAgentDriverLayer } from './codex/driver.js'
import { recordClaudeSdk, transcriptFilesFromConfig } from './transcript-recording.js'

export const agentDriverRegistryLayer = (options: { readonly runtimeExecutable?: string } = {}) =>
  Layer.effect(
    AgentDriverRegistry,
    Effect.gen(function* () {
      // Off unless a developer sets WATCHTOWER_DRIVER_TRANSCRIPTS_DIR (see tests/support/replay/README.md).
      const transcripts = yield* transcriptFilesFromConfig
      const codex = yield* Effect.provide(AgentDriver, makeCodexAgentDriverLayer({ transcripts }))
      const claude = yield* Effect.provide(
        AgentDriver,
        transcripts
          ? makeClaudeAgentDriver({ sdk: recordClaudeSdk(defaultClaudeSdk, transcripts) })
          : ClaudeAgentDriverLive,
      )
      const acp = yield* Effect.provide(
        AgentDriver,
        layerAcpAgentDriver({ runtimeExecutable: options.runtimeExecutable, transcripts }),
      )
      return AgentDriverRegistry.fromDrivers([codex, claude, acp])
    }),
  )

export const AgentDriverRegistryLive = agentDriverRegistryLayer()
