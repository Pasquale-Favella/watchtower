import { createPublicKey, verify } from 'node:crypto'

import { type ChatSummary, chatSummarySchema } from '@watchtower/shared/schemas/machines'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Schema from 'effect/Schema'

import { makeChatNewsReader } from '../src/notifications/chat-news.js'
import { pushMessage } from '../src/notifications/chat-notifications.js'
import { encryptPush, makePushKeys, pushAuthorization } from '../src/notifications/web-push.js'

const chat = (change: Partial<ChatSummary> = {}): ChatSummary => ({
  ...Schema.decodeUnknownSync(chatSummarySchema)({
    id: '7d1f6f0a-5f0e-4c57-9d3c-0f6b1c1f2a01',
    title: 'Fix the login',
    projectId: '7d1f6f0a-5f0e-4c57-9d3c-0f6b1c1f2a02',
    project: 'shop',
    status: 'running',
    lastRunStatus: 'running',
    needsYou: false,
    pendingRequestId: null,
    connectionId: null,
    lastActivityAt: '2026-12-30T10:00:00.000Z',
  }),
  ...change,
})

describe('chat notifications', () => {
  it('tells once when a chat waits, finishes or fails', () => {
    const read = makeChatNewsReader()
    const news = (change: Partial<ChatSummary>) => read(null, [chat(change)]).map(item => item.news)
    expect(news({ needsYou: true })).toEqual([])
    expect(news({})).toEqual([])
    expect(news({ status: 'awaitingInput', needsYou: true })).toEqual(['needs-you'])
    expect(news({ status: 'awaitingInput', needsYou: true })).toEqual([])
    expect(news({ status: 'awaitingInput', needsYou: true, pendingRequestId: 'run:2' })).toEqual(['needs-you'])
    expect(news({})).toEqual([])
    expect(news({ status: 'idle', lastRunStatus: 'completed' })).toEqual(['finished'])
    expect(news({ status: 'idle', lastRunStatus: 'completed' })).toEqual([])
    news({})
    expect(news({ status: 'idle', lastRunStatus: 'failed' })).toEqual(['failed'])
    news({})
    expect(news({ status: 'idle', lastRunStatus: 'interrupted' })).toEqual([])
  })

  it('keeps the chats of each machine apart', () => {
    const read = makeChatNewsReader()
    read(null, [])
    expect(read('homeserver', [chat({ needsYou: true })])).toEqual([])
    expect(read(null, [chat({ needsYou: true })])).toHaveLength(1)
  })

  it('names the machine and links to the chat', () => {
    expect(pushMessage('homeserver', chat(), 'needs-you')).toMatchObject({
      title: 'Fix the login',
      body: 'Waiting for you · shop · homeserver',
      url: `/?chat=${chat().id}&project=${chat().projectId}&machine=homeserver`,
    })
  })
})

describe('Web Push', () => {
  it('encrypts as the example of RFC 8291', () => {
    const body = encryptPush(
      'When I grow up, I want to be a watermelon',
      {
        p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
        auth: 'BTBZMqHH6r4Tts7J_aSIgg',
      },
      {
        salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'),
        privateKey: Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url'),
      },
    )
    expect(body.toString('base64url')).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    )
  })

  it('signs for the push service that receives the message', () => {
    const keys = makePushKeys()
    const header = pushAuthorization('https://push.example/device/1', keys, 1_000)
    const [head = '', claims = '', signature = ''] = header.slice('vapid t='.length).split(',')[0]?.split('.') ?? []
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toMatchObject({
      aud: 'https://push.example',
      exp: 1_000 + 12 * 60 * 60,
    })
    const point = Buffer.from(keys.publicKey, 'base64url')
    const key = createPublicKey({
      format: 'jwk',
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: point.subarray(1, 33).toString('base64url'),
        y: point.subarray(33).toString('base64url'),
      },
    })
    const signed = Buffer.from(`${head}.${claims}`)
    const isValid = verify('sha256', signed, { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))
    expect(isValid).toBe(true)
  })
})
