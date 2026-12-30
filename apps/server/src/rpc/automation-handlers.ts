import {
  type AutomationCommands,
  makeAutomationCommands,
} from '@watchtower/core/application/commands/automation-commands'
import { IdGenerator } from '@watchtower/core/ports/id-generator'
import { IdGeneratorLive } from '@watchtower/infrastructure/platform/id-generator-live'
import { rpcBoundary } from '@watchtower/infrastructure/rpc/rpc-boundary'
import { AutomationsRpcGroup } from '@watchtower/shared/rpc/automations'
import { AutomationError, automationUnavailable } from '@watchtower/shared/schemas/automation'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'

import { computerTimeZone } from '../workspace/computer-time-zone.js'
import { WorkspaceHost } from '../workspace/host.js'
import { isReacquiring } from './worker-reacquire.js'

const isAutomationError = Schema.is(AutomationError)

const safe = rpcBoundary({
  op: 'rpc.automations',
  expected: (error: unknown) =>
    isAutomationError(error) ? error : isReacquiring(error) ? automationUnavailable() : undefined,
  unexpected: automationUnavailable,
  interrupted: automationUnavailable,
}).effect

export const automationHandlers = Layer.unwrap(
  Effect.gen(function* () {
    const host = yield* WorkspaceHost
    const commands = makeAutomationCommands({
      store: host.store,
      ids: yield* Effect.provide(IdGenerator, IdGeneratorLive),
      timeZone: computerTimeZone,
    })
    const call = <A, E>(use: (automations: AutomationCommands) => Effect.Effect<A, E>) =>
      safe(Effect.andThen(host.ensureOpen, use(commands)))
    return AutomationsRpcGroup.toLayer({
      'automations:list': () => call(automations => automations.list),
      'automations:runs': ({ id }) => call(automations => automations.runs(id)),
      'automations:save': ({ id, draft }) => call(automations => automations.save(draft, { id })),
      'automations:setEnabled': ({ id, enabled }) => call(automations => automations.setEnabled(id, enabled)),
      // The start waits in the outbox, which only an open execution owner delivers.
      'automations:runNow': ({ id }) =>
        safe(
          Effect.andThen(
            host.ensureOpen,
            host.withExecution(() => commands.runNow(id)),
          ),
        ),
      'automations:delete': ({ id }) => call(automations => automations.remove(id)),
    })
  }),
)
