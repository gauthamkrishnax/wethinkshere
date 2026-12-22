import { env, exports } from 'cloudflare:workers'
import { applyD1Migrations, reset, type D1Migration } from 'cloudflare:test'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import type { Env } from '../worker/env'
import { cleanup } from '../worker/cleanup'
import worker from '../worker'

declare global {
  namespace Cloudflare {
    interface Env extends TestEnv {}
    interface GlobalProps { mainModule: typeof import('../worker/index') }
  }
}
interface TestEnv extends Env {
  TEST_MIGRATIONS: D1Migration[]
}

const origin = 'https://example.com'
let ip = 0
const call = (path: string, init?: RequestInit) =>
  exports.default.fetch(`${origin}${path}`, init)
const json = (value: unknown) => ({
  method: 'POST',
  headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': `192.0.2.${++ip}` },
  body: JSON.stringify(value),
})

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})
afterEach(async () => { vi.restoreAllMocks(); await reset() })

const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='), char => char.charCodeAt(0))
let cookie = ''
async function authorized(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  headers.set('Cookie', cookie)
  headers.set('Origin', origin)
  return call(path, { ...init, headers })
}
async function startUpload(overrides: Record<string, unknown> = {}) {
  const response = await authorized('/api/uploads', json({
    requestKey: crypto.randomUUID(), kind: 'photo', mime: 'image/png',
    filename: 'photo.png', size: png.length, width: 1, height: 1, caption: '',
    ...overrides,
  }))
  return response
}
async function uploadObject(id: string, role: 'media' | 'preview', body: Uint8Array = png, mime = 'image/png') {
  return authorized(`/api/uploads/${id}/${role}`, {
    method: 'PUT', headers: { 'Content-Type': mime, 'Content-Length': String(body.byteLength) }, body,
  })
}
async function readyPhoto() {
  const init = await startUpload()
  expect(init.status).toBe(201)
  const { id } = await init.json() as { id: string }
  expect((await uploadObject(id, 'media')).status).toBe(200)
  expect((await uploadObject(id, 'preview')).status).toBe(200)
  expect((await authorized(`/api/uploads/${id}/finalize`, { method: 'POST' })).status).toBe(200)
  return id
}

describe('shared-password access', () => {
  it('serves only the configured hint before sign-in and does not cache it', async () => {
    const request = new Request(`${origin}/api/login-hint`)
    for (const hint of ['A hint for the first password', 'A different hint after rotation']) {
      const response = await worker.fetch(request, { ...env, PASSWORD_HINT: hint })
      expect(response.status).toBe(200)
      expect(response.headers.get('Cache-Control')).toBe('private, no-store')
      expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
      expect(response.headers.get('Set-Cookie')).toBeNull()
      expect(await response.json()).toEqual({ hint })
    }
  })

  it('indicates that no login hint is configured without requiring a session', async () => {
    const response = await worker.fetch(new Request(`${origin}/api/login-hint`), { ...env, PASSWORD_HINT: '  ' })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ hint: null })
  })

  it.each([
    ['/api/session', 'GET'],
    ['/api/media', 'GET'],
    ['/api/media/known-id/file', 'GET'],
    ['/api/media/known-id/preview', 'HEAD'],
    ['/api/media/known-id/file', 'HEAD'],
    ['/api/media/known-id', 'DELETE'],
    ['/api/uploads', 'POST'],
    ['/api/notes', 'POST'],
    ['/api/notes/known-id', 'PATCH'],
    ['/api/notes/known-id', 'DELETE'],
  ])('protects %s %s without a cookie', async (path, method) => {
    const response = await call(path, { method, headers: { Origin: origin } })
    expect(response.status).toBe(401)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  })

  it('rejects a foreign origin before verifying a password', async () => {
    const init = json({ password: 'test-password-only' })
    init.headers.Origin = 'https://elsewhere.example'
    expect((await call('/api/login', init)).status).toBe(403)
  })

  it('issues a private cookie, stores only a hash, and revokes it on logout', async () => {
    const login = await call('/api/login', json({ password: 'test-password-only' }))
    expect(login.status).toBe(200)
    const cookie = login.headers.get('Set-Cookie')!
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('SameSite=Strict')
    expect(cookie).toContain('Secure')
    expect(cookie).not.toContain('Domain=')
    const token = cookie.split(';')[0]
    const sessions = await env.DB.prepare('SELECT * FROM sessions').all<{ token_hash: string; created_at: number; expires_at: number }>()
    expect(sessions.results).toHaveLength(1)
    expect(sessions.results[0].token_hash).not.toBe(token.split('=')[1])
    expect(sessions.results[0].expires_at - sessions.results[0].created_at).toBe(2_592_000_000)
    expect((await call('/api/session', { headers: { Cookie: token } })).status).toBe(200)
    expect((await call('/api/logout', { method: 'POST', headers: { Origin: origin, Cookie: token } })).status).toBe(200)
    expect((await call('/api/session', { headers: { Cookie: token } })).status).toBe(401)
  })

  it('rejects an incorrect password without issuing a session', async () => {
    const response = await call('/api/login', json({ password: 'wrong-password' }))
    expect(response.status).toBe(401)
    expect(response.headers.get('Set-Cookie')).toBeNull()
    expect((await env.DB.prepare('SELECT * FROM sessions').all()).results).toHaveLength(0)
  })

  it('rejects expired, tampered, and old-verifier sessions', async () => {
    const token = 'a'.repeat(64)
    const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('hex')
    const version = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(env.PASSWORD_VERIFIER))).toString('hex')
    await env.DB.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').bind(hash, Date.now(), Date.now() - 1, version).run()
    expect((await call('/api/session', { headers: { Cookie: `__Host-space=${token}` } })).status).toBe(401)
    await env.DB.prepare('UPDATE sessions SET expires_at = ?, auth_version = ?').bind(Date.now() + 60_000, 'old-version').run()
    expect((await call('/api/session', { headers: { Cookie: `__Host-space=${token}` } })).status).toBe(401)
    expect((await call('/api/session', { headers: { Cookie: `__Host-space=${'b'.repeat(64)}` } })).status).toBe(401)
  })

  it('limits repeated login attempts before expensive verification', async () => {
    const statuses: number[] = []
    for (let i = 0; i < 8; i++) {
      statuses.push((await call('/api/login', {
        ...json({ password: '' }),
        headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.100' },
      })).status)
    }
    expect(statuses).toContain(429)
  })
})

describe('private wall notes', () => {
  async function createNote(text: string) {
    const response = await authorized('/api/notes', json({ text }))
    expect(response.status).toBe(201)
    return await response.json() as { id: string; createdAt: number; kind: string; text: string }
  }

  beforeEach(async () => {
    const token = 'd'.repeat(64)
    const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('hex')
    const version = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(env.PASSWORD_VERIFIER))).toString('hex')
    await env.DB.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').bind(
      hash, Date.now(), Date.now() + 60_000, version,
    ).run()
    cookie = `__Host-space=${token}`
  })

  it('trims and stores a note without author identity', async () => {
    const response = await authorized('/api/notes', json({ text: '  Rainy walks with you.  ' }))
    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({
      kind: 'note', text: 'Rainy walks with you.', createdAt: expect.any(Number),
    })
    const rows = await env.DB.prepare('SELECT * FROM notes').all<Record<string, unknown>>()
    expect(rows.results).toHaveLength(1)
    expect(Object.keys(rows.results[0])).not.toContain('author')
  })

  it.each([
    ['', 400],
    ['   \n ', 400],
    ['x'.repeat(281), 400],
  ])('rejects invalid note text (%s)', async (text, status) => {
    expect((await authorized('/api/notes', json({ text }))).status).toBe(status)
  })

  it('counts Unicode code points when enforcing the note limit', async () => {
    const text = '💌'.repeat(280)
    const response = await authorized('/api/notes', json({ text }))
    expect(response.status).toBe(201)
    expect((await response.json() as { text: string }).text).toBe(text)
  })

  it('edits note text without changing its original position', async () => {
    const note = await createNote('Before the rain')
    const edited = await authorized(`/api/notes/${note.id}`, {
      ...json({ text: 'After the rain' }), method: 'PATCH',
    })

    expect(edited.status, await edited.clone().text()).toBe(200)
    expect(await edited.json()).toMatchObject({
      id: note.id, kind: 'note', text: 'After the rain', createdAt: note.createdAt,
    })
  })

  it('deletes a note so it no longer appears in the wall feed', async () => {
    const note = await createNote('A note to keep')

    expect((await authorized(`/api/notes/${note.id}`, { method: 'DELETE' })).status).toBe(200)
    const catalogue = await (await authorized('/api/media')).json() as { items: { id: string }[] }
    expect(catalogue.items.some(item => item.id === note.id)).toBe(false)
  })

  it('paginates notes and ready media in stable order across timestamp and ID ties', async () => {
    const shared = await createNote('Same moment')
    const older = await createNote('Earlier moment')
    await env.DB.prepare('UPDATE notes SET created_at = 123456 WHERE id = ?').bind(shared.id).run()
    await env.DB.prepare('UPDATE notes SET created_at = 123455 WHERE id = ?').bind(older.id).run()
    await env.DB.prepare(
      `INSERT INTO media (id, request_key, kind, mime, filename, size, width, height, caption, created_at, state, media_key, preview_key)
       VALUES (?, ?, 'photo', 'image/png', 'shared.png', 1, 1, 1, '', 123456, 'ready', 'media/shared/file', 'media/shared/preview')`,
    ).bind(shared.id, crypto.randomUUID()).run()

    const items: { kind: string; id: string }[] = []
    let path: string | null = '/api/media?limit=1'
    while (path) {
      const page = await (await authorized(path)).json() as {
        items: { kind: string; id: string }[]
        nextCursor: string | null
      }
      items.push(...page.items)
      path = page.nextCursor ? `/api/media?limit=1&cursor=${encodeURIComponent(page.nextCursor)}` : null
    }

    expect(items.map(({ kind, id }) => ({ kind, id }))).toEqual([
      { kind: 'note', id: shared.id },
      { kind: 'photo', id: shared.id },
      { kind: 'note', id: older.id },
    ])
    expect(new Set(items.map(item => `${item.kind}:${item.id}`)).size).toBe(items.length)
  })
})

describe('private media lifecycle', () => {
  beforeEach(async () => {
    const token = 'c'.repeat(64)
    const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('hex')
    const version = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(env.PASSWORD_VERIFIER))).toString('hex')
    await env.DB.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').bind(hash, Date.now(), Date.now() + 60_000, version).run()
    cookie = `__Host-space=${token}`
  })

  it('keeps pending files private until both objects are finalized', async () => {
    const response = await startUpload()
    const { id } = await response.json() as { id: string }
    expect(response.status).toBe(201)
    expect((await uploadObject(id, 'media')).status).toBe(200)
    expect((await authorized(`/api/uploads/${id}/finalize`, { method: 'POST' })).status).toBe(409)
    expect((await authorized(`/api/media/${id}/file`)).status).toBe(404)
    const catalogue = await (await authorized('/api/media')).json() as { items: unknown[] }
    expect(catalogue.items).toHaveLength(0)
    expect((await uploadObject(id, 'preview')).status).toBe(200)
    expect((await authorized(`/api/uploads/${id}/finalize`, { method: 'POST' })).status).toBe(200)
    expect((await authorized(`/api/media/${id}/file`)).status).toBe(200)
  })

  it.each([
    ['photo', 'image/jpeg', 25_000_000, 201],
    ['photo', 'image/jpeg', 25_000_001, 413],
    ['video', 'video/mp4', 80_000_000, 201],
    ['video', 'video/mp4', 80_000_001, 413],
    ['photo', 'image/svg+xml', 50, 415],
    ['photo', 'image/png', 0, 400],
  ])('enforces %s/%s size %s server-side', async (kind, mime, size, status) => {
    expect((await startUpload({ kind, mime, size, duration: kind === 'video' ? 5 : undefined })).status).toBe(status)
  })

  it('rejects forged MIME declarations without publishing an object', async () => {
    const body = new TextEncoder().encode('<html><script>alert(1)</script></html>')
    const { id } = await (await startUpload({ size: body.length })).json() as { id: string }
    expect((await uploadObject(id, 'media', body)).status).toBe(415)
    expect((await env.MEDIA.list()).objects).toHaveLength(0)
  })

  it('requires known exact lengths and bounds preview sizes', async () => {
    const { id } = await (await startUpload()).json() as { id: string }
    const wrong = await authorized(`/api/uploads/${id}/media`, {
      method: 'PUT', headers: { 'Content-Type': 'image/png', 'Content-Length': String(png.length + 1) }, body: png,
    })
    expect(wrong.status).toBe(400)
    const preview = await authorized(`/api/uploads/${id}/preview`, {
      method: 'PUT', headers: { 'Content-Type': 'image/png', 'Content-Length': '1000001' }, body: png,
    })
    expect(preview.status).toBe(413)
  })

  it('makes initiation/finalization retries safe and prevents ready-object overwrites', async () => {
    const requestKey = crypto.randomUUID()
    const first = await (await startUpload({ requestKey })).json() as { id: string }
    const second = await (await startUpload({ requestKey })).json() as { id: string }
    expect(second.id).toBe(first.id)
    expect((await startUpload({ requestKey, filename: 'different.png' })).status).toBe(409)
    await uploadObject(first.id, 'media')
    await uploadObject(first.id, 'preview')
    const finalize = () => authorized(`/api/uploads/${first.id}/finalize`, { method: 'POST' })
    expect((await finalize()).status).toBe(200)
    expect((await finalize()).status).toBe(200)
    expect((await uploadObject(first.id, 'media')).status).toBe(409)
    const list = await (await authorized('/api/media')).json() as { items: { id: string }[] }
    expect(list.items.map(item => item.id)).toEqual([first.id])
  })

  it('does not finalize while an upload claim is active', async () => {
    const { id } = await (await startUpload()).json() as { id: string }
    await uploadObject(id, 'media')
    await uploadObject(id, 'preview')
    await env.DB.prepare("UPDATE media SET upload_token = 'active' WHERE id = ?").bind(id).run()
    expect((await authorized(`/api/uploads/${id}/finalize`, { method: 'POST' })).status).toBe(409)
  })

  it('supports private closed, open, and suffix byte ranges and HEAD', async () => {
    const id = await readyPhoto()
    for (const [range, start, end] of [
      ['bytes=0-3', 0, 3], ['bytes=4-', 4, png.length - 1], ['bytes=-4', png.length - 4, png.length - 1],
    ] as const) {
      const response = await authorized(`/api/media/${id}/file`, { headers: { Range: range } })
      expect(response.status).toBe(206)
      expect(response.headers.get('Content-Range')).toBe(`bytes ${start}-${end}/${png.length}`)
      expect(response.headers.get('Cache-Control')).toBe('private, no-store')
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(png.slice(start, end + 1))
    }
    const head = await authorized(`/api/media/${id}/file`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('Content-Length')).toBe(String(png.length))
    expect(await head.text()).toBe('')
    const unauthenticated = await call(`/api/media/${id}/file`, { headers: { Range: 'bytes=0-3' } })
    expect(unauthenticated.status).toBe(401)
  })

  it('returns 416 for invalid ranges without leaking a public response', async () => {
    const id = await readyPhoto()
    for (const range of ['bytes=999-', 'bytes=4-1', 'bytes=0-1,4-5', 'bytes=-0']) {
      const response = await authorized(`/api/media/${id}/file`, { headers: { Range: range } })
      expect(response.status).toBe(416)
      expect(response.headers.get('Content-Range')).toBe(`bytes */${png.length}`)
    }
  })

  it('paginates tied timestamps without duplicates and updates captions', async () => {
    const first = await readyPhoto()
    const second = await readyPhoto()
    await env.DB.prepare('UPDATE media SET created_at = 123456').run()
    const page = await (await authorized('/api/media?limit=1')).json() as { items: { id: string }[]; nextCursor: string }
    const next = await (await authorized(`/api/media?limit=1&cursor=${encodeURIComponent(page.nextCursor)}`)).json() as { items: { id: string }[]; nextCursor: string | null }
    expect(new Set([...page.items, ...next.items].map(item => item.id))).toEqual(new Set([first, second]))
    expect(next.nextCursor).toBeNull()
    expect((await authorized(`/api/media/${first}`, { ...json({ caption: 'Our first memory' }), method: 'PATCH' })).status).toBe(200)
    const all = await (await authorized('/api/media')).json() as { items: { id: string; caption: string }[] }
    expect(all.items.find(item => item.id === first)?.caption).toBe('Our first memory')
    expect((await authorized('/api/media?cursor=not-a-cursor')).status).toBe(400)
  })

  it('deletes media and previews idempotently and denies later reads', async () => {
    const id = await readyPhoto()
    expect((await authorized(`/api/media/${id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await authorized(`/api/media/${id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await authorized(`/api/media/${id}/preview`)).status).toBe(404)
    expect((await env.MEDIA.list()).objects).toHaveLength(0)
  })

  it('cancels a pending upload without allowing cancellation to delete a ready memory', async () => {
    const pending = await (await startUpload()).json() as { id: string }
    await uploadObject(pending.id, 'media')
    expect((await authorized(`/api/uploads/${pending.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await env.MEDIA.list()).objects).toHaveLength(0)
    const ready = await readyPhoto()
    expect((await authorized(`/api/uploads/${ready}`, { method: 'DELETE' })).status).toBe(409)
    expect((await authorized(`/api/media/${ready}/file`)).status).toBe(200)
  })

  it('reconciles stale pending uploads and orphan objects without deleting ready memories', async () => {
    const ready = await readyPhoto()
    const pending = await (await startUpload()).json() as { id: string }
    await uploadObject(pending.id, 'media')
    await env.MEDIA.put('media/orphan/media/old-attempt', png)
    const realNow = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(realNow + 48 * 60 * 60 * 1000)
    await cleanup(env)
    await cleanup(env)
    expect(await env.DB.prepare('SELECT id FROM media WHERE id = ?').bind(pending.id).first()).toBeNull()
    expect(await env.DB.prepare("SELECT id FROM media WHERE id = ? AND state = 'ready'").bind(ready).first()).not.toBeNull()
    expect((await env.MEDIA.list()).objects).toHaveLength(2)
    expect(await env.MEDIA.head('media/orphan/media/old-attempt')).toBeNull()
  })

  it('retains a deletion tombstone when R2 fails and reconciles it on retry', async () => {
    const id = await readyPhoto()
    const brokenBucket = new Proxy(env.MEDIA, {
      get(target, property) {
        if (property === 'delete') return async () => { throw new Error('Simulated R2 outage') }
        const value = Reflect.get(target, property)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await worker.fetch(new Request(`${origin}/api/media/${id}`, {
      method: 'DELETE', headers: { Origin: origin, Cookie: cookie },
    }), { ...env, MEDIA: brokenBucket })
    expect(response.status).toBe(500)
    expect((await authorized(`/api/media/${id}/file`)).status).toBe(404)
    expect(await env.DB.prepare("SELECT id FROM media WHERE state = 'deleting'").first()).not.toBeNull()
    await cleanup(env)
    expect((await env.MEDIA.list()).objects).toHaveLength(0)
    expect(await env.DB.prepare('SELECT id FROM media').first()).toBeNull()
  })

  it.each(['pending', 'ready'])('preserves an attached object after an ambiguous D1 commit with state %s', async finalState => {
    const { id } = await (await startUpload()).json() as { id: string }
    await uploadObject(id, 'preview')
    const failAfterCommit = (statement: D1PreparedStatement): D1PreparedStatement => new Proxy(statement, {
      get(target, property) {
        if (property === 'bind') return (...values: unknown[]) => failAfterCommit(target.bind(...values))
        if (property === 'run') return async () => {
          await target.run()
          if (finalState === 'ready') {
            const finalized = await authorized(`/api/uploads/${id}/finalize`, { method: 'POST' })
            if (finalized.status !== 200) throw new Error('Concurrent finalization failed')
          }
          throw new Error('Simulated lost D1 response after commit')
        }
        const value = Reflect.get(target, property)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const database = new Proxy(env.DB, {
      get(target, property) {
        if (property === 'prepare') return (sql: string) => {
          const statement = target.prepare(sql)
          return sql.includes('UPDATE media SET media_key = ?') ? failAfterCommit(statement) : statement
        }
        const value = Reflect.get(target, property)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await worker.fetch(new Request(`${origin}/api/uploads/${id}/media`, {
      method: 'PUT', body: png,
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'image/png', 'Content-Length': String(png.length) },
    }), { ...env, DB: database })
    expect(response.status).toBe(500)
    const row = await env.DB.prepare('SELECT media_key, state FROM media WHERE id = ?').bind(id).first<{ media_key: string; state: string }>()
    expect(row?.state).toBe(finalState)
    expect(await env.MEDIA.head(row!.media_key)).not.toBeNull()
    expect((await authorized(`/api/uploads/${id}/finalize`, { method: 'POST' })).status).toBe(200)
    const file = await authorized(`/api/media/${id}/file`)
    expect(file.status).toBe(200)
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(png)
  })
})
