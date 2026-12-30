import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto'

import type { PushSubscription } from '@watchtower/shared/schemas/push'

const CURVE = 'prime256v1'
const RECORD_SIZE = 4_096
/** Push services refuse a longer life. */
const TOKEN_LIFETIME_SECONDS = 12 * 60 * 60
/** Whom a push service may contact about this software, not about its user. */
const CONTACT = 'https://github.com/Pasquale-Favella/watchtower'

export interface PushKeys {
  /** The uncompressed P-256 point, base64url: what a browser asks for when it subscribes. */
  readonly publicKey: string
  readonly privateKey: string
}

export function makePushKeys(): PushKeys {
  const ecdh = createECDH(CURVE)
  const publicKey = ecdh.generateKeys('base64url')
  return { publicKey, privateKey: ecdh.getPrivateKey('base64url') }
}

const expand = (secret: Buffer, salt: Buffer, info: string | Buffer, length: number): Buffer =>
  Buffer.from(hkdfSync('sha256', secret, salt, info, length))

/** RFC 8291: only the browser can read the message, not the push service that delivers it. */
export function encryptPush(
  message: string,
  subscription: Pick<PushSubscription, 'p256dh' | 'auth'>,
  random: { readonly salt: Buffer; readonly privateKey?: Buffer } = { salt: randomBytes(16) },
): Buffer {
  const browserKey = Buffer.from(subscription.p256dh, 'base64url')
  const ecdh = createECDH(CURVE)
  if (random.privateKey) ecdh.setPrivateKey(random.privateKey)
  else ecdh.generateKeys()
  const ownKey = ecdh.getPublicKey()
  const secret = expand(
    ecdh.computeSecret(browserKey),
    Buffer.from(subscription.auth, 'base64url'),
    Buffer.concat([Buffer.from('WebPush: info\0'), browserKey, ownKey]),
    32,
  )
  const key = expand(secret, random.salt, 'Content-Encoding: aes128gcm\0', 16)
  const nonce = expand(secret, random.salt, 'Content-Encoding: nonce\0', 12)
  const cipher = createCipheriv('aes-128-gcm', key, nonce)
  const recordSize = Buffer.alloc(4)
  recordSize.writeUInt32BE(RECORD_SIZE)
  return Buffer.concat([
    random.salt,
    recordSize,
    Buffer.from([ownKey.length]),
    ownKey,
    cipher.update(message, 'utf8'),
    // Marks the last record.
    cipher.update(Buffer.from([2])),
    cipher.final(),
    cipher.getAuthTag(),
  ])
}

const jsonPart = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')

/** RFC 8292: shows the push service that the sender is the one the browser subscribed to. */
export function pushAuthorization(endpoint: string, keys: PushKeys, nowSeconds: number): string {
  const point = Buffer.from(keys.publicKey, 'base64url')
  const privateKey = createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: point.subarray(1, 33).toString('base64url'),
      y: point.subarray(33).toString('base64url'),
      d: keys.privateKey,
    },
  })
  const claims = { aud: new URL(endpoint).origin, exp: nowSeconds + TOKEN_LIFETIME_SECONDS, sub: CONTACT }
  const content = `${jsonPart({ typ: 'JWT', alg: 'ES256' })}.${jsonPart(claims)}`
  const signature = sign('sha256', Buffer.from(content), { key: privateKey, dsaEncoding: 'ieee-p1363' })
  return `vapid t=${content}.${signature.toString('base64url')}, k=${keys.publicKey}`
}
