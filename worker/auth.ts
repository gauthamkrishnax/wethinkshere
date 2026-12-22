import { timingSafeEqual } from 'node:crypto'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import type { Env } from './env'
import { HttpError, json, readJson } from './http'

const cookieName = '__Host-space'
const lifetime = 30 * 24 * 60 * 60 * 1000
const cookieOptions = 'Path=/; Secure; HttpOnly; SameSite=Strict'

export async function digest(value: string): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))
}

function verifier(env: Env): string {
  if (!/^hmac-sha256\$[a-f0-9]{64}\$[a-f0-9]{64}$/.test(env.PASSWORD_VERIFIER ?? '')) {
    throw new HttpError(503, 'The shared password is not configured. Ask the site operator to complete password setup.')
  }
  return env.PASSWORD_VERIFIER
}

function sessionToken(request: Request): string | undefined {
  return request.headers.get('Cookie')?.split(';').map(part => part.trim())
    .find(part => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1)
}

/** Returns the stored hash of the current session token. */
export async function requireSession(request: Request, env: Env): Promise<string> {
  const version = await digest(verifier(env))
  const token = sessionToken(request)
  if (!token || !/^[a-f0-9]{64}$/.test(token)) throw new HttpError(401, 'Please unlock your space.')
  const session = await env.DB.prepare(
    'SELECT token_hash FROM sessions WHERE token_hash = ? AND expires_at > ? AND auth_version = ?',
  ).bind(await digest(token), Date.now(), version).first<{ token_hash: string }>()
  if (!session) throw new HttpError(401, 'Your session expired. Please unlock your space again.')
  return session.token_hash
}

export async function login(request: Request, env: Env): Promise<Response> {
  const { success } = await env.LOGIN_LIMITER.limit({
    key: `login:${request.headers.get('CF-Connecting-IP') ?? 'local'}`,
  })
  if (!success) {
    return json({ error: 'Too many attempts. Wait a minute before trying again.' }, 429, { 'Retry-After': '60' })
  }
  const stored = verifier(env)
  const { password } = await readJson(request)
  if (typeof password !== 'string' || password.length === 0 || password.length > 256) {
    throw new HttpError(400, 'Enter a password of at most 256 characters.')
  }
  const [, key, expected] = stored.split('$')
  const hmacKey = await crypto.subtle.importKey('raw', hexToBytes(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const actual = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, new TextEncoder().encode(password)))
  if (!timingSafeEqual(actual, hexToBytes(expected))) {
    throw new HttpError(401, 'That password is not right. Please try again.')
  }
  const token = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
  const now = Date.now()
  await env.DB.prepare('INSERT INTO sessions (token_hash, created_at, expires_at, auth_version) VALUES (?, ?, ?, ?)')
    .bind(await digest(token), now, now + lifetime, await digest(stored)).run()
  return json({ authenticated: true }, 200, {
    'Set-Cookie': `${cookieName}=${token}; ${cookieOptions}; Max-Age=${lifetime / 1000}`,
  })
}

export async function logout(request: Request, env: Env): Promise<Response> {
  const token = sessionToken(request)
  if (token) {
    const hash = await digest(token)
    await env.DB.batch([
      env.DB.prepare('DELETE FROM push_subscriptions WHERE session_hash = ?').bind(hash),
      env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(hash),
    ])
  }
  return json({ authenticated: false }, 200, { 'Set-Cookie': `${cookieName}=; ${cookieOptions}; Max-Age=0` })
}
