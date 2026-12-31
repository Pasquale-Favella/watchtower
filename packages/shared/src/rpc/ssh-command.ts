import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

/** A command for the `watchtower` of another machine. */
export const sshInvocationSchema = Schema.Struct({
  /** The name the user reaches that machine with, for the hints it prints. */
  host: Schema.String,
  args: Schema.Array(Schema.String),
})
export type SshInvocation = Schema.Schema.Type<typeof sshInvocationSchema>

const payloadSchema = Schema.StringFromBase64Url.pipe(Schema.decodeTo(Schema.fromJsonString(sshInvocationSchema)))
const encodePayload = Schema.encodeSync(payloadSchema)
const decodePayload = Schema.decodeUnknownEffect(payloadSchema)

const MARKER = 'over-ssh'

/**
 * The command line that runs `invocation` over SSH, where `watchtower service install` put the command. Which shell
 * reads it is not known before signing in, so sh, fish, PowerShell and cmd must all accept the same text:
 *
 * - cmd has no single quotes: it fails to find `~`, silently, and goes on after `&`. The others see one ignored word.
 * - No shell changes a base64url payload.
 * - PowerShell would report every failure as 1 without the last part, which leaves the code as it is elsewhere.
 */
export const sshCommandLine = (invocation: SshInvocation): string =>
  String.raw`~/.local/bin/watchtower ' 2>nul&.local\bin\watchtower.cmd ' ${MARKER} ${encodePayload(invocation)} ;exit $LASTEXITCODE`

/** What the arguments of a process started by `sshCommandLine` ask for. None when a person typed them. */
export const receivedOverSsh = Effect.fn('SshCommand.received')(function* (argv: readonly string[]) {
  if (argv[1] !== MARKER) return Option.none<SshInvocation>()
  return Option.some(yield* decodePayload(argv[2]))
})
