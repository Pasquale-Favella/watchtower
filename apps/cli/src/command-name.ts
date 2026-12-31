import * as Config from 'effect/Config'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'

/** Set by `--on` for the command it runs on the other machine. */
export const SSH_NAME_VARIABLE = 'WATCHTOWER_SSH_NAME'

export const sshName = Config.option(Config.String(SSH_NAME_VARIABLE))

/** What a hint must begin with to work where the person reads it. */
export const commandName = Effect.map(sshName, name =>
  Option.match(name, { onNone: () => 'watchtower', onSome: host => `watchtower --on ${host}` }),
)
