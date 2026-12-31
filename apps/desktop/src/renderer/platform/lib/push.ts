import { PUSH_PATH, type PushStatus, pushStatusSchema } from '@watchtower/shared/schemas/push'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import { browserFetch, isBrowser } from './browser-api.js'

const WORKER_PATH = '/service-worker.js'

/** `install` is iOS outside the installed app, and `insecure` a page without HTTPS. */
export type PushState = 'on' | 'off' | 'blocked' | 'install' | 'insecure' | 'unsupported'

const decodeStatus = Schema.decodeUnknownSync(pushStatusSchema)

async function serverStatus(): Promise<PushStatus> {
  const response = await browserFetch(PUSH_PATH)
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

/** A subscription made for a key the server no longer has cannot be used, nor replaced while it exists. */
const usesKey = (subscription: PushSubscription, publicKey: string): boolean => {
  const bytes = new Uint8Array(subscription.options.applicationServerKey ?? new ArrayBuffer(0))
  const encoded = btoa(String.fromCharCode(...bytes))
  return encoded.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') === publicKey
}

async function subscribe(): Promise<void> {
  const { pushManager } = await navigator.serviceWorker.ready
  const { publicKey } = await serverStatus()
  let subscription = await pushManager.getSubscription()
  if (!subscription || !usesKey(subscription, publicKey)) {
    await subscription?.unsubscribe()
    subscription = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey })
  }
  const { endpoint, keys } = subscription.toJSON()
  const response = await browserFetch(PUSH_PATH, {
    method: 'PUT',
    body: JSON.stringify({ endpoint, p256dh: keys?.['p256dh'], auth: keys?.['auth'] }),
  })
  if (!response.ok) throw new Error('Watchtower could not save it.')
}

async function turnOn(): Promise<PushState> {
  // First, while the tap still counts as the user's own gesture.
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return permission === 'denied' ? 'blocked' : 'off'
  await navigator.serviceWorker.register(WORKER_PATH)
  await subscribe()
  return 'on'
}

async function turnOff(): Promise<PushState> {
  const response = await browserFetch(PUSH_PATH, { method: 'DELETE' })
  if (!response.ok) throw new Error('Watchtower did not answer.')
  await (await ownSubscription())?.unsubscribe()
  return 'off'
}

export const pushState = Effect.tryPromise(readState)
export const setPush = (on: boolean) => Effect.tryPromise(on ? turnOn : turnOff)

/** The browser may replace its subscription, and the server lose it, without telling the other. */
export async function renewPush(): Promise<void> {
  if (!isBrowser() || !('serviceWorker' in navigator) || !('Notification' in window)) return
  try {
    if (Notification.permission === 'granted' && (await ownSubscription())) await subscribe()
  } catch {
    // Tried again when the page is next opened.
  }
}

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
