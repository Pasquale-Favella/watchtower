import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'

import {
  type AgentDriver,
  type AgentDriverFailure,
  DriverUnavailableError,
  InvalidDriverStateError,
} from '@/core/ports/agent-driver.js'

export class AgentDriverRegistry extends Context.Service<
  AgentDriverRegistry,
  {
    readonly driverIds: ReadonlyArray<string>
    readonly resolve: (driverId: string) => Effect.Effect<AgentDriver['Service'], AgentDriverFailure>
  }
>()('watchtower/core/AgentDriverRegistry') {
  /** Pure construction; duplicate ids throw InvalidDriverStateError. */
  static readonly fromDrivers = (drivers: ReadonlyArray<AgentDriver['Service']>): AgentDriverRegistry['Service'] => {
    const byId = new Map<string, AgentDriver['Service']>()
    for (const driver of drivers) {
      if (byId.has(driver.driverId)) {
        throw new InvalidDriverStateError({ operation: 'registerDriver', driver: driver.driverId })
      }
      byId.set(driver.driverId, driver)
    }
    return AgentDriverRegistry.of({
      driverIds: Object.freeze(Array.from(byId.keys())),
      resolve: Effect.fn('AgentDriverRegistry.resolve')(function* (driverId: string) {
        const driver = byId.get(driverId)
        if (!driver) {
          return yield* new DriverUnavailableError({ operation: 'resolveDriver', driver: driverId })
        }
        return driver
      }),
    })
  }
}
