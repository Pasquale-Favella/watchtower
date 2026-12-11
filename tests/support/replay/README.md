# Recorded transcript replay

Driver tests can replay a recorded conversation between a driver and its agent instead of scripting a fake peer by
hand. A transcript is an NDJSON file under `tests/fixtures/transcripts/<driver>/`; the replay peer plays the agent's side
and asserts the driver's side.

## Transcript format

One JSON object per line (blank lines are skipped):

| field     | meaning                                                                                        |
| --------- | ---------------------------------------------------------------------------------------------- |
| `dir`     | `in`: agent to driver, replayed. `out`: driver to agent, asserted.                             |
| `channel` | Optional. Which kind of traffic the frame belongs to (see below). Defaults to the peer's main one. |
| `frame`   | The JSON-RPC frame or SDK object, exactly as it crossed the boundary.                          |
| `delayMs` | Optional recorded gap before the frame. Replay ignores it; it documents real pacing.            |
| `note`    | Optional comment for readers.                                                                   |

Lines run in order. An `in` line is delivered at once. An `out` line waits for the driver's next frame on that channel
and compares it with the recording, so every `in` line after it is held until the driver has sent it. Frames on other
channels queue meanwhile: only the order within a channel is asserted.

### Peers and channels

- `json-rpc.ts` (`makeJsonRpcReplay`) is a `JsonRpcTransport` for the ACP driver (`makeAcpDriver({ transportFactory })`)
  and the Codex driver (`codexAgentDriverFromTransport`). Channel `jsonrpc` carries the NDJSON frames; an `in` line on
  channel `eof` ends the agent's output as if the process exited.
- `claude-sdk.ts` (`makeClaudeReplay`) is a `ClaudeAgentSdk` for `makeClaudeAgentDriver({ sdk })`; one transcript covers
  one `query()`. Channels: `message` (`in`: `SDKMessage`s the query yields; `out`: `SDKUserMessage`s the driver
  streams into the prompt), `canUseTool` (`in`: `{ toolName, input, options }` invokes the driver's callback once the
  driver has consumed every message before it; `out`: the `PermissionResult` it returns), `control` (`out`:
  `{ subtype: 'interrupt' }` or `{ subtype: 'set_permission_mode', mode }`) and `end` (`in`: the message stream ends).

### Tolerated differences

`match.ts` compares a live outbound frame with the recording under `FrameRules`:

- `capture`: values the driver generates. JSON-RPC request ids and Claude user-message uuids are bound to the live
  value instead of compared.
- `rewriteInbound`: recorded references to captured values (response ids, `user_message_uuid`, the Claude
  `session_id`) are replaced by the bound live values before an `in` frame is delivered.
- `ignore`: paths that vary between runs (timestamps, durations); pass extra rules through the peer's `rules` option.
- `normalize`: a last-resort function applied to both frames.

Everything else must be deeply equal (key order and `undefined` members do not matter).

## Writing a test

```ts
it.effect('...', () =>
  Effect.gen(function* () {
    const replay = yield* makeJsonRpcReplay(yield* loadTranscript('acp/prompt-tool-permission.ndjson'))
    const driver = makeAcpDriver({ clientVersion: 'test', transportFactory: () => Effect.succeed(replay.transport) })
    const connection = yield* replay.guard(driver.connect({ connectionId: 'acp-replay' }))
    // ... drive the session, wrapping each step in replay.guard
    yield* replay.awaitComplete
  }),
)
```

Wrap every step that waits on the agent in `replay.guard`: when the driver sends something the transcript does not
expect, the step fails at once with a `ReplayMismatch` naming the transcript line, the differing path and the live frame,
instead of hanging. `replay.awaitComplete` waits for the last line and fails if the driver sent frames the transcript
lacks. The test reacts to driver events (answering a `requestPending`, interrupting on `toolStarted`) through the
public session API; the transcript holds only wire traffic. Frames the driver sends after the transcript ends (a close
on scope exit) are not asserted.

## Recording a real transcript

The drivers can record their own traffic. This is a development tool and is off by default: set
`WATCHTOWER_DRIVER_TRANSCRIPTS_DIR` to a directory before starting the app (`npm run dev`), and the agent driver registry
wraps each driver seam with `src/infrastructure/agent-harnesses/drivers/transcript-recording.ts`. The variable is read
once, through `AppConfig.features.driverTranscriptsDir`; without it nothing is wrapped and nothing is written.

- One file per connection for ACP (`acp-<time>-<id>.ndjson`) and Codex (`codex-...`), one per `query()` for Claude
  (`claude-...`, catalog probes included), created with mode `0600`.
- Frames are scrubbed before they reach the disk: string values under credential-like keys (`authorization`, `token`,
  `secret`, `password`, `api key`, `cookie`, `credential`), bearer tokens, `sk-`/GitHub token and JWT shapes,
  and the home directory, which becomes `~`. Scrubbing is a safety net, not a review: read the file before committing it.
- Recording is best effort. A file that cannot be created or written records nothing and never affects the driver.

The wrappers follow the rules below, which also describe how to capture by hand at the same seam the replay plugs into,
so the fixture contains exactly what the driver saw:

- ACP and Codex: wrap the `JsonRpcTransport` the driver gets (the ACP `transportFactory` or the transport passed to
  `codexAgentDriverFromTransport`). Write each line read from `input` as `{"dir":"in","frame":...}` and each line passed
  to `write` as `{"dir":"out","frame":...}`, with `delayMs` from the previous frame. Record from `initialize` on.
- Claude: wrap the `ClaudeAgentSdk`. Log each message the `Query` yields as `in`, each message pulled from the prompt
  iterable as `out`, each `canUseTool` call as an `in` `canUseTool` line (drop `signal`) with its result as the next
  `out` `canUseTool` line, and each `interrupt`/`setPermissionMode` call as an `out` `control` line.

Then, before committing the file under `tests/fixtures/transcripts/<driver>/<scenario>.ndjson`:

1. Remove secrets and personal data the scrubber cannot recognise: account emails, names, private repository content,
   and anything else that should not be public.
2. Make the session context match the test's: the workspace path, the access mode, the client version (`test` for ACP).
3. Keep the ids the driver generated as recorded; the replay binds them. Ids the agent chose (sessions, tool calls,
   its own request ids) are compared literally.
4. Trim long streams to the frames the test needs, keeping the order.

Run the test once: a `ReplayMismatch` prints the live frame, which shows exactly what to fix in the fixture.
