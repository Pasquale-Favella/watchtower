import { PUSH_PATH, type PushStatus, pushStatusSchema } from '@watchtower/shared/schemas/push'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import { isBrowser } from './browser-api.js'

const WORKER_PATH = '/service-worker.js'

/** `install` is iOS outside the installed app, and `insecure` a page without HTTPS. */
export type PushState = 'on' | 'off' | 'blocked' | 'install' | 'insecure' | 'unsupported'

const decodeStatus = Schema.decodeUnknownSync(pushStatusSchema)

async function serverStatus(): Promise<PushStatus> {
  const response = await fetch(PUSH_PATH, { cache: 'no-store' })
  if (!response.ok) throw new Error('Watchtower did not answer.')
  return decodeStatus(await response.json())
}

const ownSubscription = async (): Promise<PushSubscription | null> =>
  (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()) ?? null

async function readState(): Promise<PushState> {
  if (!window.isSecureContext) return 'insecure'
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))
    return 'standalone' in navigator && navigator.standalone === false ? 'install' : 'unsupported'
  if (Notification.permission === 'denied') return 'blocked'
  if (Notification.permission !== 'granted' || !(await ownSubscription())) return 'off'
  return (await serverStatus()).subscribed ? 'on' : 'off'
}

async function turnOn(): Promise<PushState> {
  // First, while the tap still counts as the user's own gesture.
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return permission === 'denied' ? 'blocked' : 'off'
  await navigator.serviceWorker.register(WORKER_PATH)
  const { pushManager } = await navigator.serviceWorker.ready
  const { publicKey } = await serverStatus()
  // A subscription made for a key the server no longer has cannot be used, nor replaced while it exists.
  await (await pushManager.getSubscription())?.unsubscribe()
  const subscription = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey })
  const { endpoint, keys } = subscription.toJSON()
  const response = await fetch(PUSH_PATH, {
    method: 'PUT',
    body: JSON.stringify({ endpoint, p256dh: keys?.['p256dh'], auth: keys?.['auth'] }),
  })
  if (!response.ok) throw new Error('Watchtower could not save it.')
  return 'on'
}

async function turnOff(): Promise<PushState> {
  const response = await fetch(PUSH_PATH, { method: 'DELETE' })
  if (!response.ok) throw new Error('Watchtower did not answer.')
  await (await ownSubscription())?.unsubscribe()
  return 'off'
}

export const pushState = Effect.tryPromise(readState)
export const setPush = (on: boolean) => Effect.tryPromise(on ? turnOn : turnOff)

/** A tap on a notification while Watchtower is open. */
export function followOpenedNotifications(): void {
  if (!isBrowser() || !('serviceWorker' in navigator)) return
  navigator.serviceWorker.addEventListener('message', event => {
    const message: unknown = event.data
    if (typeof message !== 'object' || message === null || !('url' in message) || typeof message.url !== 'string')
      return
    if (message.url.startsWith('/?')) window.location.assign(message.url)
  })
}
