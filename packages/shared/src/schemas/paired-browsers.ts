import * as Schema from 'effect/Schema'

export const MAX_BROWSERS = 32

export const pairedBrowserSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String.check(Schema.isMaxLength(80)),
  pairedAt: Schema.String,
})
export type PairedBrowser = Schema.Schema.Type<typeof pairedBrowserSchema>

export const pairingCodeSchema = Schema.Struct({ code: Schema.String, expiresAt: Schema.String })
export type PairingCode = Schema.Schema.Type<typeof pairingCodeSchema>
