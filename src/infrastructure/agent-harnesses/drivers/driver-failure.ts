import type { AgentDriverFailureClass, AgentDriverOperation } from '@/core/ports/agent-driver.js'

/**
 * Failure constructor bound to one driver id. The kind is the class, so each site names its tag; native error text
 * goes in `cause` and never into the message.
 */
export function driverFailures(driver: string) {
  return <C extends AgentDriverFailureClass>(
    Failure: C,
    operation: AgentDriverOperation,
    cause?: unknown,
  ): InstanceType<C> =>
    new Failure(cause === undefined ? { driver, operation } : { driver, operation, cause }) as InstanceType<C>
}
