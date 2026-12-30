// Shows what the server sends while Watchtower is closed (ADR 0069). It stores nothing: without the computer there is
// nothing to show.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

const windows = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true })

async function show(message) {
  const open = await windows()
  const subscription = await self.registration.pushManager.getSubscription()
  // Safari withdraws the permission when a message shows nothing.
  const mustShow = !subscription || new URL(subscription.endpoint).hostname.endsWith('.apple.com')
  if (!mustShow && open.some(client => client.focused)) return
  await self.registration.showNotification(message.title, {
    body: message.body,
    tag: message.tag,
    renotify: true,
    icon: '/icon-192.png',
    data: { url: message.url },
  })
}

async function openChat(url) {
  const [client] = await windows()
  if (!client) return self.clients.openWindow(url)
  client.postMessage({ type: 'open-chat', url })
  return client.focus()
}

self.addEventListener('push', event => event.waitUntil(show(event.data.json())))
self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil(openChat(event.notification.data.url))
})
