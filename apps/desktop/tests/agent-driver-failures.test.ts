import {
  AgentDriverFailure,
  type AgentDriverFailureClass,
  AuthenticationRequiredError,
  DriverDisconnectedError,
  DriverTimeoutError,
  DriverUnavailableError,
  InvalidDriverStateError,
  isAgentDriverFailure,
  isAuthenticationRequiredError,
  OutcomeUncertainError,
  ProtocolError,
  UnsupportedAgentOperation,
} from '@watchtower/core/ports/agent-driver'
import { driverFailures } from '@watchtower/infrastructure/agent-harnesses/drivers/driver-failure'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'

import { agentDriverFailureCodes } from '@/platform/electron/main/rpc/workspace-handlers.js'

/** The wire code each legacy `AgentDriverError` code mapped to before the failures were split by kind. */
const legacyWireCodes = {
  'driver-unavailable': 'unavailable',
  'authentication-required': 'unavailable',
  'protocol-error': 'failed',
  disconnected: 'unavailable',
  'invalid-state': 'failed',
  timeout: 'failed',
  'outcome-uncertain': 'failed',
} as const

const kinds: ReadonlyArray<readonly [AgentDriverFailureClass, keyof typeof legacyWireCodes]> = [
  [DriverUnavailableError, 'driver-unavailable'],
  [AuthenticationRequiredError, 'authentication-required'],
  [ProtocolError, 'protocol-error'],
  [DriverDisconnectedError, 'disconnected'],
  [InvalidDriverStateError, 'invalid-state'],
  [DriverTimeoutError, 'timeout'],
  [OutcomeUncertainError, 'outcome-uncertain'],
]

describe('agent driver failures', () => {
  it('maps every failure kind to the wire code its legacy code had', () => {
    const tags = AgentDriverFailure.members.map(member => new member({ operation: 'submit' })._tag)
    expect(Object.keys(agentDriverFailureCodes).sort()).toEqual([...tags].sort())
    expect(kinds).toHaveLength(tags.length)
    for (const [Failure, legacy] of kinds) {
      const failure = new Failure({ operation: 'submit' })
      expect(agentDriverFailureCodes[failure._tag]).toBe(legacyWireCodes[legacy])
    }
  })

  it('derives the message from bounded attributes and keeps native text only in the cause', () => {
    const secret = 'token=sk-live-123 at C:/Users/someone/.codex/auth.json'
    for (const [Failure] of kinds) {
      const failure = new Failure({ operation: 'interrupt', driver: 'codex-app-server', cause: new Error(secret) })
      expect(failure.message).toContain('codex-app-server')
      expect(failure.message).toContain('interrupt')
      expect(failure.message).not.toContain('sk-live')
      expect(String(failure)).not.toContain('sk-live')
      expect(isAgentDriverFailure(failure)).toBe(true)
    }
    expect(new ProtocolError({ operation: 'events' }).message).toBe(
      'The agent driver received an unexpected agent response (events).',
    )
  })

  it.effect('binds a driver id and lets callers branch on the tag', () =>
    Effect.gen(function* () {
      const failure = driverFailures('acp')
      const cause = new Error('native')
      const authentication = failure(AuthenticationRequiredError, 'openSession', cause)
      expect(authentication).toMatchObject({
        _tag: 'AuthenticationRequiredError',
        driver: 'acp',
        operation: 'openSession',
        cause,
      })
      expect(isAuthenticationRequiredError(authentication)).toBe(true)
      expect(
        isAgentDriverFailure(new UnsupportedAgentOperation({ operation: 'steer', reason: 'no-native-operation' })),
      ).toBe(false)

      const handled = yield* Effect.fail(failure(DriverTimeoutError, 'close')).pipe(
        Effect.catchTags({
          DriverTimeoutError: error => Effect.succeed(`timed out: ${error.operation}`),
        }),
      )
      expect(handled).toBe('timed out: close')
    }),
  )
})
