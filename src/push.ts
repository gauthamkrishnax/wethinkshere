import { api, apiNoContent, sendJson } from './api'
import { decodeKey, subscribedWithKey } from './push-key'

export type PushState = 'unsupported' | 'blocked' | 'off' | 'on'

const NOT_CONFIGURED = 'Notifications are not set up yet. Ask the site operator to add the push keys.'

export function pushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

async function subscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.ready
  return registration.pushManager.getSubscription()
}

async function serverKey(): Promise<string | null> {
  return (await api<{ publicKey: string | null }>('/api/push/key')).publicKey
}

async function register(current: PushSubscription): Promise<void> {
  const { endpoint, keys } = current.toJSON()
  await apiNoContent('/api/push/subscription', sendJson('PUT', { endpoint, keys }))
}

async function subscribeWith(key: string, existing: PushSubscription | null): Promise<void> {
  let current = existing
  if (current && !subscribedWithKey(current.options.applicationServerKey, key)) {
    await current.unsubscribe()
    current = null
  }
  current ??= await (await navigator.serviceWorker.ready).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeKey(key) })
  await register(current)
}

/** Reattaches an existing subscription to the current session, for example after a session expired. */
export async function syncPush(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported'
  if (Notification.permission === 'denied') return 'blocked'
  const existing = await subscription()
  if (!existing || Notification.permission !== 'granted') return 'off'
  const key = await serverKey()
  if (!key) return 'off'
  await subscribeWith(key, existing)
  return 'on'
}

export async function enablePush(): Promise<void> {
  const key = await serverKey()
  if (!key) throw new Error(NOT_CONFIGURED)
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') {
    throw new Error('Notifications are blocked for this site. Allow them in your browser’s site settings, then try again.')
  }
  await subscribeWith(key, await subscription())
}

export async function disablePush(): Promise<void> {
  const existing = await subscription()
  if (!existing) return
  await apiNoContent('/api/push/subscription', sendJson('DELETE', { endpoint: existing.endpoint }))
  await existing.unsubscribe()
}

/** Stops notifications on this device before logging out. The server also drops the session's subscriptions. */
export async function forgetPushOnThisDevice(): Promise<void> {
  if (!pushSupported()) return
  const existing = await subscription()
  if (existing && !await existing.unsubscribe()) throw new Error('This browser did not turn off notifications.')
}
