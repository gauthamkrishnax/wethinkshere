// Notifications only. There is deliberately no fetch handler and no cache, so
// private photos, videos, and the catalogue are never stored for offline use.
const messages = {
  memory: count => ({
    title: 'WeThinksHere',
    body: count > 1 ? `💌 ${count} new memories on your wall` : '💌 A new memory on your wall',
    url: '/',
  }),
  chat: () => ({ title: 'Ash & Mr. Nair are chatting 💬', body: 'A new Little Us chat is waiting.', url: '/little-us' }),
  // Chrome requires a visible notification for every push, even one it cannot read.
  update: () => ({ title: 'WeThinksHere', body: 'Something new is waiting for you.', url: '/' }),
}

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

self.addEventListener('push', event => {
  event.waitUntil((async () => {
    let type = 'update'
    try {
      const data = event.data?.json()
      if (data && Object.hasOwn(messages, data.type)) type = data.type
    } catch (error) {
      console.error('Could not read a push message.', error)
    }
    // Memories fold into one notification whose count grows until it is opened or dismissed.
    const open = await self.registration.getNotifications({ tag: type })
    const count = type === 'memory' ? open.reduce((total, item) => Math.max(total, item.data?.count ?? 1), 0) + 1 : 1
    const { title, body, url } = messages[type](count)
    await self.registration.showNotification(title, {
      body, tag: type, renotify: true, icon: '/icons/icon-192.png', badge: '/icons/badge-96.png', data: { url, count },
    })
  })())
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const url = new URL(event.notification.data?.url ?? '/', self.location.origin).href
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const existing = windows.find(client => new URL(client.url).origin === self.location.origin)
    if (!existing) {
      await self.clients.openWindow(url)
      return
    }
    const focused = await existing.focus()
    if (focused.url !== url) {
      try {
        await focused.navigate(url)
      } catch (error) {
        console.error('Could not open the notification target in the existing window.', error)
        await self.clients.openWindow(url)
      }
    }
  })())
})
