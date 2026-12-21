import type {
  AgentDriverFailureClass,
  AgentDriverOperation,
  UnsupportedAgentOperationReason,
} from '@watchtower/core/ports/agent-driver'
import { UnsupportedAgentOperation } from '@watchtower/core/ports/agent-driver'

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

/** `UnsupportedAgentOperation` constructor bound to one driver id; the reason code picks the fixed message. */
export function unsupportedOperations(driver: string) {
  return (
    operation: UnsupportedAgentOperation['operation'],
    reason: UnsupportedAgentOperationReason,
  ): UnsupportedAgentOperation => new UnsupportedAgentOperation({ driver, operation, reason })
}
