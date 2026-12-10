# Agent drivers: invariants

Each driver adapts one native protocol (ACP over stdio, the Claude Agent SDK, the Codex app server) to the
`AgentDriver` port in `src/core/ports/agent-driver.ts`. Read ADR 0039 (identity and execution ownership) before
editing; ADR 0042 covers access-mode reports on resumed sessions, ADR 0044 the orchestration endpoint a driver attaches.
`tests/agent-driver-contract.test.ts` holds the contract every driver must pass.

## Capabilities are evidence, not intent

- Report a capability as `supported` only when the protocol said so (ACP `initialize`/`session/new` capabilities,
  the SDK's initialization result, Codex `initialize`). Otherwise report `unsupported` or `unknown` with a restriction.
  Never promote a guess into a guarantee.
- An operation the session cannot do fails with `UnsupportedAgentOperation` (for example ACP `steer`, or
  `loadSession` without `session/load`). Do not emulate it with a workaround that has different semantics.
- No emulated permissions. Map each access mode to the native policy (Claude `permissionMode` + hooks, Codex
  `approvalPolicy`/sandbox). Where the native side cannot confirm the policy it applied, report it as `unconfirmed`;
  never answer approval requests yourself to make a mode look supported.

## Run lifecycle comes from protocol signals

- Acceptance, `turnStarted`, native turn ids and terminal events come from what the native side reported (Claude
  waits for the SDK echo of the prompt, Codex buffers events before `turn/start` is accepted). Never fabricate a turn
  id, and never treat a closed stream alone as success: it ends the run as failed or `outcome-uncertain`.
- Every terminal path (completed, interrupted, failed, stream ended, session closed, overflow) must: mark the run
  terminal once, end or fail its channel, drop the run's open tool calls and subagent entries, and reject or forget
  its pending permission/question requests. A request left pending blocks the conversation forever.
- Delivery that may have reached the native side before an error is `outcome-uncertain`, not `failed`.

## Run channel

- Events go through `run-channel.ts` (`makeRunChannel` / `offerRunEvent` / `runChannelEvents`): a bounded queue
  with count and byte limits. The module only answers whether an event fits; each driver owns its overflow policy and
  keeps it: ACP fails the run and poisons the connection, Codex fails the queue once and marks the run overflowed,
  Claude stops the session with a `disconnected` error. Changing a policy is a behaviour change, not a refactor.
- Never offer to a channel without checking the result, and never block the protocol reader on a full queue.

## Effect boundaries

- SDK and transport callbacks run outside Effect. Capture the context once when the connection is built
  (`Context.omit(Scope.Scope)(yield* Effect.context())`, then `Effect.runPromiseWith`) and run callbacks with it, so
  logs and spans reach the runtime. Never use a context-less `Effect.runPromise` in a driver.
- Timeouts are `Effect.timeoutOption` / `Effect.timeout` on the Clock, not `Promise.race` + `setTimeout`.
  (The Claude `canUseTool` acceptance wait still has one; it is a tracked follow-up, do not copy it.)
- Connection resources live in the caller's Scope; `close(deadlineMs)` must finish within the deadline.

## Translators are pure

- `*/translation.ts` and `acp/catalog.ts` map native messages to `AgentDriverEvent`s and catalogs. They take data
  and return data: no I/O, no Effect services, no mutable driver state. Keep state (active run, tool maps, request
  maps) in `driver.ts` and unit-test translators directly (`tests/*-translation.test.ts`).
- Decode native payloads with Schema and drop or bound what does not fit. Free-form native text never goes into an
  error `message`; errors carry fixed messages per code (see `docs/agents/effect-services.md`).
