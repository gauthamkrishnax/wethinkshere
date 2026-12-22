import type { Env } from './env'
import { digest } from './auth'
import { HttpError, json, readJson } from './http'
import { isAuthSecret, isP256PublicKey, parseVapid, pushRequest, type PushTarget, type VapidKeys } from './web-push'

export type PushEvent = 'memory' | 'chat'
export type Notify = (event: PushEvent) => void

const MAX_SUBSCRIPTIONS = 20
const TTL_SECONDS = 24 * 60 * 60
const PUSH_TIMEOUT_MS = 10_000
// Only well-known browser push services, so the Worker never posts to arbitrary URLs.
const pushHosts = [/^fcm\.googleapis\.com$/, /^([\w-]+\.)*push\.services\.mozilla\.com$/, /^([\w-]+\.)*notify\.windows\.com$/, /^web\.push\.apple\.com$/]

function vapid(env: Env): VapidKeys | null {
  try {
    return parseVapid(env)
  } catch (error) {
    console.error('Push notifications are misconfigured.', { reason: error instanceof Error ? error.message : 'unknown' })
    throw new HttpError(503, 'Notifications are not set up correctly. Ask the site operator to check the VAPID keys.')
  }
}

function endpoint(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) throw new HttpError(400, 'This device sent an invalid push subscription.')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new HttpError(400, 'This device sent an invalid push subscription.')
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !pushHosts.some(host => host.test(url.hostname))) {
    throw new HttpError(400, 'This browser uses a push service that is not supported.')
  }
  return url.href
}

async function subscribe(request: Request, env: Env, session: string): Promise<Response> {
  if (!vapid(env)) throw new HttpError(503, 'Notifications are not set up yet. Ask the site operator to add the VAPID keys.')
  const body = await readJson(request)
  const keys = body.keys as Record<string, unknown> | undefined
  const target: PushTarget = { endpoint: endpoint(body.endpoint), p256dh: String(keys?.p256dh ?? ''), auth: String(keys?.auth ?? '') }
  if (!isP256PublicKey(target.p256dh) || !isAuthSecret(target.auth)) {
    throw new HttpError(400, 'This device sent an invalid push subscription.')
  }
  const existing = await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE endpoint != ?').bind(target.endpoint).first<{ n: number }>()
  if ((existing?.n ?? 0) >= MAX_SUBSCRIPTIONS) {
    throw new HttpError(409, 'Too many devices have notifications on. Log out on an old device, then try again.')
  }
  await env.DB.prepare(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, session_hash, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, session_hash = excluded.session_hash`,
  ).bind(target.endpoint, target.p256dh, target.auth, session, Date.now()).run()
  return new Response(null, { status: 204 })
}

async function unsubscribe(request: Request, env: Env, session: string): Promise<Response> {
  const body = await readJson(request)
  if (typeof body.endpoint !== 'string') throw new HttpError(400, 'Send the subscription endpoint to remove.')
  await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND session_hash = ?').bind(body.endpoint, session).run()
  return new Response(null, { status: 204 })
}

export async function pushRoute(request: Request, env: Env, session: string): Promise<Response> {
  const path = new URL(request.url).pathname
  if (path === '/api/push/key' && request.method === 'GET') {
    let publicKey: string | null = null
    try {
      publicKey = parseVapid(env)?.publicKey ?? null
    } catch {
      publicKey = null
    }
    return json({ publicKey })
  }
  if (path === '/api/push/subscription' && request.method === 'PUT') return subscribe(request, env, session)
  if (path === '/api/push/subscription' && request.method === 'DELETE') return unsubscribe(request, env, session)
  throw new HttpError(404, 'This endpoint does not exist.')
}

export async function sendPush(env: Env, exceptSession: string, event: PushEvent): Promise<void> {
  let keys: VapidKeys | null
  try {
    keys = parseVapid(env)
  } catch (error) {
    console.error('Push notifications are misconfigured.', { reason: error instanceof Error ? error.message : 'unknown' })
    return
  }
  // Without keys no device can subscribe, so there is nobody to notify.
  if (!keys) return
  const vapidKeys = keys
  const version = await digest(env.PASSWORD_VERIFIER)
  const { results } = await env.DB.prepare(
    `SELECT p.endpoint, p.p256dh, p.auth FROM push_subscriptions p
     JOIN sessions s ON s.token_hash = p.session_hash
     WHERE p.session_hash != ? AND s.expires_at > ? AND s.auth_version = ?`,
  ).bind(exceptSession, Date.now(), version).all<PushTarget>()
  await Promise.all(results.map(async target => {
    try {
      const response = await fetch(await pushRequest(target, { type: event }, vapidKeys, TTL_SECONDS), { signal: AbortSignal.timeout(PUSH_TIMEOUT_MS) })
      if (response.status === 404 || response.status === 410) {
        await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(target.endpoint).run()
      } else if (!response.ok) {
        // Never log the endpoint: it is a bearer capability for the device.
        console.error('Push delivery failed.', { status: response.status })
      }
    } catch (error) {
      console.error('Push delivery failed.', { reason: error instanceof Error ? error.name : 'unknown' })
    }
  }))
}
