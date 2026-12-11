import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { AgentDriver } from '@/core/ports/agent-driver.js'
import { AgentDriverRegistry } from '@/core/ports/agent-driver-registry.js'
import { layerAcpAgentDriver } from '@/infrastructure/agent-harnesses/drivers/acp/driver.js'
import {
  ClaudeAgentDriverLive,
  defaultClaudeSdk,
  makeClaudeAgentDriver,
} from '@/infrastructure/agent-harnesses/drivers/claude/driver.js'
import { makeCodexAgentDriverLayer } from '@/infrastructure/agent-harnesses/drivers/codex/driver.js'
import {
  recordClaudeSdk,
  transcriptFilesFromConfig,
} from '@/infrastructure/agent-harnesses/drivers/transcript-recording.js'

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
