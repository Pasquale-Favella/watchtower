import type {
  AgentDriverFailureClass,
  AgentDriverOperation,
  UnsupportedAgentOperationReason,
} from '@watchtower/core/ports/agent-driver'
import { UnsupportedAgentOperation } from '@watchtower/core/ports/agent-driver'

/** Native error text goes in `cause`, never into the message. */
export function driverFailures(driver: string) {
  return <C extends AgentDriverFailureClass>(
    Failure: C,
    operation: AgentDriverOperation,
    cause?: unknown,
  ): InstanceType<C> =>
    new Failure(cause === undefined ? { driver, operation } : { driver, operation, cause }) as InstanceType<C>
}

export function unsupportedOperations(driver: string) {
  return (
    operation: UnsupportedAgentOperation['operation'],
    reason: UnsupportedAgentOperationReason,
  ): UnsupportedAgentOperation => new UnsupportedAgentOperation({ driver, operation, reason })
}
