import { env, exports } from 'cloudflare:workers'
import { applyD1Migrations, createExecutionContext, reset, waitOnExecutionContext, type D1Migration } from 'cloudflare:test'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import type { Env } from '../worker/env'
import { cleanup } from '../worker/cleanup'
import worker from '../worker'
import { toBase64Url } from '../worker/web-push'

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
    ['/api/little-us/characters.svg', 'GET'],
    ['/api/little-us/characters.svg', 'HEAD'],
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

  it('serves the Little Us artwork privately and stops serving it after logout', async () => {
    const login = await call('/api/login', json({ password: 'test-password-only' }))
    expect(login.status).toBe(200)
    const headers = { Cookie: login.headers.get('Set-Cookie')!.split(';')[0], Origin: origin }
    const path = '/api/little-us/characters.svg'

    const response = await call(path, { headers })
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toMatch(/^image\/svg\+xml\b/)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    const svg = await response.text()
    expect(svg).toMatch(/^<svg\b/)
    expect(svg).toContain('Mr. Nair and Ash')
    expect(svg).toContain('id="charcoal-twin"')
    expect(svg).toContain('id="teal-twin"')

    const head = await call(path, { headers, method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('Content-Type')).toBe(response.headers.get('Content-Type'))
    expect(head.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await head.text()).toBe('')

    expect((await call('/api/logout', { headers, method: 'POST' })).status).toBe(200)
    expect((await call(path, { headers })).status).toBe(401)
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

describe('Little Us chats', () => {
  const profileText = 'Ash calls him Nairoo. They fight over the last bite of biryani.'
  const validChat = (summary = 'They debate biryani.') => ({
    summary,
    messages: [
      { speaker: 'ash', text: 'Biryani tonight?', motion: 'talk' },
      { speaker: 'mr-nair', text: 'Only if I get the potato.', motion: 'laugh' },
      { speaker: 'ash', text: 'Absolutely not.', motion: 'fight' },
      { speaker: 'mr-nair', text: 'Then I shall sulk.', motion: 'sad' },
      { speaker: 'ash', text: 'Fine, half the potato.', motion: 'kiss' },
      { speaker: 'mr-nair', text: 'Deal. Nap first.', motion: 'sleep' },
    ],
  })
  const reply = (content: unknown) => Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] })
  const aiEnv = (extra: Partial<Env> = {}) => ({ ...env, OPENAI_API_KEY: 'test-key', OPENAI_MODEL: 'test-model', ...extra })

  function mockOpenAI(...responses: (Response | Error | (() => Promise<Response>))[]) {
    const prompts: string[] = []
    let call = 0
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      expect(String(input instanceof Request ? input.url : input)).toBe('https://api.openai.com/v1/chat/completions')
      const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] }
      prompts.push(body.messages.map(entry => entry.content).join('\n'))
      const next = responses[Math.min(call++, responses.length - 1)] ?? reply(validChat(`Chat ${call}`))
      if (next instanceof Error) throw next
      return typeof next === 'function' ? next() : next.clone()
    })
    return { spy, prompts }
  }

  async function little(path: string, init: RequestInit = {}, extra: Partial<Env> = {}) {
    const headers = new Headers(init.headers)
    headers.set('Cookie', cookie)
    if (!headers.has('Origin')) headers.set('Origin', origin)
    return worker.fetch(new Request(`${origin}${path}`, { ...init, headers }), aiEnv(extra))
  }
  const send = (method: string, value: unknown) => ({
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  })
  const newChat = (extra: Partial<Env> = {}, value: unknown = {}) => little('/api/little-us/chat', send('POST', value), extra)
  async function saveProfile() {
    expect((await little('/api/little-us/profile', send('PUT', { text: profileText }))).status).toBe(200)
  }
  async function insertChat(index: number, createdAt: number, type = 'silly') {
    const id = crypto.randomUUID()
    await env.DB.prepare('INSERT INTO little_us_chats (id, type, summary, messages, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, type, `Old summary ${index}`, JSON.stringify(validChat().messages), createdAt, createdAt).run()
    return id
  }

  beforeEach(async () => {
    const token = 'e'.repeat(64)
    const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('hex')
    const version = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(env.PASSWORD_VERIFIER))).toString('hex')
    await env.DB.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').bind(hash, Date.now(), Date.now() + 60 * 60 * 1000 * 10, version).run()
    cookie = `__Host-space=${token}`
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('requires a session on every chat route and never caches responses', async () => {
    const id = crypto.randomUUID()
    const routes: [string, RequestInit][] = [
      ['/api/little-us/profile', {}], ['/api/little-us/profile', send('PUT', { text: 'x' })],
      ['/api/little-us/chat', send('POST', {})], ['/api/little-us/chats', {}],
      [`/api/little-us/chats/${id}`, {}], [`/api/little-us/chats/${id}`, { method: 'DELETE' }],
    ]
    for (const [path, init] of routes) {
      const response = await worker.fetch(new Request(`${origin}${path}`, { ...init, headers: { ...init.headers, Origin: origin } }), aiEnv())
      expect(response.status).toBe(401)
    }
    const profile = await little('/api/little-us/profile')
    expect(profile.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await profile.json()).toEqual({ text: '', updatedAt: null, devRegenerate: false })
  })

  it('trims the profile, enforces its limit, and checks the origin', async () => {
    expect((await little('/api/little-us/profile', send('PUT', { text: 'x'.repeat(2001) }))).status).toBe(400)
    expect((await little('/api/little-us/profile', send('PUT', { text: '   ' }))).status).toBe(400)
    expect((await little('/api/little-us/profile', { ...send('PUT', { text: 'Hi' }), headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' } })).status).toBe(403)
    expect((await little('/api/little-us/profile', send('PUT', { text: `  ${profileText}  ` }))).status).toBe(200)
    expect(await (await little('/api/little-us/profile')).json()).toMatchObject({ text: profileText })
  })

  it('does not generate without a profile', async () => {
    const { spy } = mockOpenAI()
    expect((await newChat()).status).toBe(400)
    expect(spy).not.toHaveBeenCalled()
  })

  it('generates once, reuses the chat for two hours, then writes a different type', async () => {
    await saveProfile()
    const { spy, prompts } = mockOpenAI()
    const first = await newChat()
    expect(first.status).toBe(200)
    expect(first.headers.get('Cache-Control')).toBe('private, no-store')
    const chat = await first.json() as { id: string; type: string; fresh: boolean; expiresAt: number; createdAt: number; messages: unknown[] }
    expect(chat).toMatchObject({ fresh: true, devRegenerate: false, summary: 'Chat 1' })
    expect(chat.messages).toHaveLength(6)
    expect(chat.expiresAt - chat.createdAt).toBe(2 * 60 * 60 * 1000)
    expect(prompts[0]).toContain(profileText)

    expect(await (await newChat()).json()).toMatchObject({ id: chat.id, fresh: false })
    expect(spy).toHaveBeenCalledTimes(1)

    const realNow = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(realNow + 2 * 60 * 60 * 1000 + 1)
    const later = await (await newChat()).json() as { id: string; type: string; fresh: boolean }
    expect(later.fresh).toBe(true)
    expect(later.id).not.toBe(chat.id)
    expect(later.type).not.toBe(chat.type)
    expect(prompts[1]).toContain('Chat 1')
  })

  it('sends only the 30 most recent summaries', async () => {
    await saveProfile()
    for (let index = 0; index < 35; index++) await insertChat(index, 1000 + index)
    const { prompts } = mockOpenAI()
    expect((await newChat()).status).toBe(200)
    expect(prompts[0]).toContain('Old summary 34')
    expect(prompts[0]).toContain('Old summary 5')
    expect(prompts[0]).not.toContain('Old summary 4"')
    expect(prompts[0]).not.toContain('Old summary 0"')
  })

  it.each([
    ['invalid output', () => reply({ ...validChat(), messages: validChat().messages.slice(0, 2) }), 502],
    ['a provider error', () => Response.json({ error: { message: 'secret provider detail' } }, { status: 500 }), 502],
    ['a timeout', () => new DOMException('timed out', 'TimeoutError'), 504],
  ])('stores nothing after %s and does not leak details', async (_, make, status) => {
    await saveProfile()
    mockOpenAI(make())
    const response = await newChat()
    expect(response.status).toBe(status)
    expect(JSON.stringify(await response.json())).not.toContain('secret provider detail')
    expect(await env.DB.prepare('SELECT id FROM little_us_chats').first()).toBeNull()
    expect(await env.DB.prepare('SELECT lock_token FROM little_us_generation').first()).toEqual({ lock_token: null })
  })

  it('explains a missing key or model without calling the provider', async () => {
    await saveProfile()
    const { spy } = mockOpenAI()
    expect((await newChat({ OPENAI_API_KEY: undefined })).status).toBe(503)
    expect((await newChat({ OPENAI_MODEL: ' ' })).status).toBe(503)
    expect(spy).not.toHaveBeenCalled()
  })

  it('lets only one of two simultaneous requests call the provider', async () => {
    await saveProfile()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const { spy } = mockOpenAI(async () => { await gate; return reply(validChat()) })
    const first = newChat()
    await vi.waitUntil(() => spy.mock.calls.length === 1)
    const second = await newChat()
    expect(second.status).toBe(409)
    release()
    expect((await first).status).toBe(200)
    expect(await (await newChat()).json()).toMatchObject({ fresh: false })
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('recovers from a stale lock', async () => {
    await saveProfile()
    await env.DB.prepare("UPDATE little_us_generation SET lock_token = 'crashed', locked_until = ?").bind(Date.now() - 1).run()
    mockOpenAI()
    expect((await newChat()).status).toBe(200)
  })

  it('lists history newest first in pages and opens one chat', async () => {
    const ids = []
    for (let index = 0; index < 25; index++) ids.push(await insertChat(index, 5000 + index))
    const page = await (await little('/api/little-us/chats')).json() as { items: { id: string; summary: string }[]; nextCursor: string }
    expect(page.items).toHaveLength(20)
    expect(page.items[0]).toMatchObject({ id: ids[24], summary: 'Old summary 24', type: 'silly' })
    const rest = await (await little(`/api/little-us/chats?cursor=${encodeURIComponent(page.nextCursor)}`)).json() as { items: { id: string }[]; nextCursor: null }
    expect(rest.items.map(item => item.id)).toEqual(ids.slice(0, 5).reverse())
    expect(rest.nextCursor).toBeNull()
    const one = await little(`/api/little-us/chats/${ids[3]}`)
    expect(await one.json()).toMatchObject({ id: ids[3], messages: validChat().messages })
    expect((await little(`/api/little-us/chats/${crypto.randomUUID()}`)).status).toBe(404)
    expect((await little('/api/little-us/chats?cursor=nonsense')).status).toBe(400)
  })

  it('deletes chats permanently, out of history and later prompts', async () => {
    await saveProfile()
    const old = await insertChat(1, 1000)
    const { prompts } = mockOpenAI()
    const current = await (await newChat()).json() as { id: string }
    expect(prompts[0]).toContain('Old summary 1')

    expect((await little(`/api/little-us/chats/${old}`, { method: 'DELETE', headers: { Origin: 'https://evil.example' } })).status).toBe(403)
    expect((await little(`/api/little-us/chats/${old}`, { method: 'DELETE' })).status).toBe(204)
    expect((await little(`/api/little-us/chats/${old}`, { method: 'DELETE' })).status).toBe(404)
    expect((await little(`/api/little-us/chats/${current.id}`, { method: 'DELETE' })).status).toBe(204)
    expect((await (await little('/api/little-us/chats')).json() as { items: unknown[] }).items).toEqual([])

    const next = await (await newChat()).json() as { fresh: boolean; id: string }
    expect(next.fresh).toBe(true)
    expect(prompts[1]).not.toContain('Old summary 1')
    expect(prompts[1]).not.toContain('Chat 1')
  })

  it('forces a new chat only when the development flag is on', async () => {
    await saveProfile()
    const { spy } = mockOpenAI()
    const first = await (await newChat()).json() as { id: string }
    expect((await newChat({}, { force: true })).status).toBe(403)
    expect(spy).toHaveBeenCalledTimes(1)

    const dev = { LITTLE_US_DEV_REGENERATE: 'true' }
    expect(await (await little('/api/little-us/profile', {}, dev)).json()).toMatchObject({ devRegenerate: true })
    const forced = await (await newChat(dev, { force: true })).json() as { id: string; fresh: boolean; devRegenerate: boolean }
    expect(forced).toMatchObject({ fresh: true, devRegenerate: true })
    expect(forced.id).not.toBe(first.id)
    expect(spy).toHaveBeenCalledTimes(2)

    // Only the newest chat can be current, even after deleting it.
    expect((await little(`/api/little-us/chats/${forced.id}`, { method: 'DELETE' })).status).toBe(204)
    expect(await (await newChat()).json()).toMatchObject({ fresh: true })
    expect(spy).toHaveBeenCalledTimes(3)

    mockOpenAI(reply({ ...validChat(), summary: '' }))
    expect((await newChat(dev, { force: true })).status).toBe(502)
  })
})

describe('push notifications', () => {
  // RFC 8291 Appendix A application server keys, reused as test VAPID keys.
  const vapid = {
    VAPID_PUBLIC_KEY: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
    VAPID_PRIVATE_KEY: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
    VAPID_SUBJECT: 'mailto:us@example.com',
  }
  const pushEnv = (extra: Partial<Env> = {}) => ({ ...env, ...vapid, ...extra })
  const sessions = { a: 'a'.repeat(64), b: 'b'.repeat(64), c: 'c'.repeat(64) }
  const hex = async (value: string) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))).toString('hex')

  async function addSession(token: string, { expiresAt = Date.now() + 60_000, version }: { expiresAt?: number; version?: string } = {}) {
    await env.DB.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').bind(
      await hex(token), Date.now(), expiresAt, version ?? await hex(env.PASSWORD_VERIFIER),
    ).run()
  }

  async function as(token: string, path: string, init: RequestInit = {}, extra: Partial<Env> = {}) {
    const headers = new Headers(init.headers)
    headers.set('Cookie', `__Host-space=${token}`)
    if (!headers.has('Origin')) headers.set('Origin', origin)
    const ctx = createExecutionContext()
    const response = await worker.fetch(new Request(`${origin}${path}`, { ...init, headers }), pushEnv(extra), ctx)
    await waitOnExecutionContext(ctx)
    return response
  }
  const body = (method: string, value: unknown) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) })

  async function device(name: string) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair
    const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer)
    const auth = crypto.getRandomValues(new Uint8Array(16))
    return {
      endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
      keys: { p256dh: toBase64Url(publicKey), auth: toBase64Url(auth) },
      async read(message: Uint8Array) {
        const hkdf = async (salt: Uint8Array, ikm: Uint8Array, info: string | Uint8Array, length: number) => new Uint8Array(await crypto.subtle.deriveBits(
          { name: 'HKDF', hash: 'SHA-256', salt, info: typeof info === 'string' ? new TextEncoder().encode(info) : info },
          await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), length * 8))
        const salt = message.slice(0, 16)
        const serverPublic = message.slice(21, 21 + message[20])
        const server = await crypto.subtle.importKey('raw', serverPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
        const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: server } as SubtleCryptoDeriveKeyAlgorithm, pair.privateKey, 256))
        const info = new Uint8Array([...new TextEncoder().encode('WebPush: info\0'), ...publicKey, ...serverPublic])
        const ikm = await hkdf(auth, secret, info, 32)
        const key = await crypto.subtle.importKey('raw', await hkdf(salt, ikm, 'Content-Encoding: aes128gcm\0', 16), 'AES-GCM', false, ['decrypt'])
        const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: await hkdf(salt, ikm, 'Content-Encoding: nonce\0', 12) },
          key, message.slice(21 + message[20])))
        expect(plain.at(-1)).toBe(2)
        return JSON.parse(new TextDecoder().decode(plain.slice(0, -1))) as unknown
      },
    }
  }
  type Device = Awaited<ReturnType<typeof device>>

  async function subscribe(token: string, target: Device, extra: Partial<Env> = {}) {
    return as(token, '/api/push/subscription', body('PUT', { endpoint: target.endpoint, keys: target.keys }), extra)
  }

  function mockPush(status = 201, openAI?: () => Response) {
    const sent: { endpoint: string; headers: Headers; body: Uint8Array }[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init)
      if (request.url === 'https://api.openai.com/v1/chat/completions' && openAI) return openAI()
      sent.push({ endpoint: request.url, headers: request.headers, body: new Uint8Array(await request.arrayBuffer()) })
      return new Response(null, { status })
    })
    return sent
  }

  beforeEach(async () => {
    await addSession(sessions.a)
    await addSession(sessions.b)
  })

  it('shares the public key only with signed-in devices', async () => {
    expect((await call('/api/push/key')).status).toBe(401)
    expect(await (await as(sessions.a, '/api/push/key')).json()).toEqual({ publicKey: vapid.VAPID_PUBLIC_KEY })
    expect(await (await as(sessions.a, '/api/push/key', {}, { VAPID_PRIVATE_KEY: undefined })).json()).toEqual({ publicKey: null })
  })

  it('accepts only well-formed subscriptions to known push services', async () => {
    const phone = await device('phone')
    expect((await subscribe(sessions.a, phone, { VAPID_PUBLIC_KEY: undefined })).status).toBe(503)
    expect((await as(sessions.a, '/api/push/subscription', { ...body('PUT', { endpoint: phone.endpoint, keys: phone.keys }), headers: {
      'Content-Type': 'application/json', Origin: 'https://evil.example',
    } })).status).toBe(403)
    for (const bad of [
      { endpoint: 'https://example.com/push', keys: phone.keys },
      { endpoint: 'http://fcm.googleapis.com/fcm/send/x', keys: phone.keys },
      { endpoint: phone.endpoint, keys: { ...phone.keys, p256dh: 'short' } },
      { endpoint: phone.endpoint, keys: { ...phone.keys, auth: phone.keys.p256dh } },
    ]) {
      expect((await as(sessions.a, '/api/push/subscription', body('PUT', bad))).status).toBe(400)
    }
    expect((await subscribe(sessions.a, phone)).status).toBe(204)
    expect((await subscribe(sessions.a, phone)).status).toBe(204)
    const { results } = await env.DB.prepare('SELECT endpoint, session_hash FROM push_subscriptions').all()
    expect(results).toEqual([{ endpoint: phone.endpoint, session_hash: await hex(sessions.a) }])
  })

  it('notifies other devices but not the one that added a note', async () => {
    const [mine, theirs] = [await device('mine'), await device('theirs')]
    await subscribe(sessions.a, mine)
    await subscribe(sessions.b, theirs)
    const sent = mockPush()
    expect((await as(sessions.a, '/api/notes', body('POST', { text: 'Thinking of you' }))).status).toBe(201)
    expect(sent.map(entry => entry.endpoint)).toEqual([theirs.endpoint])
    const [push] = sent
    expect(push.headers.get('Content-Encoding')).toBe('aes128gcm')
    expect(push.headers.get('TTL')).toBe('86400')
    expect(push.headers.get('Authorization')).toMatch(new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${vapid.VAPID_PUBLIC_KEY}$`))
    expect(await theirs.read(push.body)).toEqual({ type: 'memory' })
  })

  it('notifies once when a photo or video is published, not when finalize is retried', async () => {
    cookie = `__Host-space=${sessions.a}`
    const theirs = await device('theirs')
    await subscribe(sessions.b, theirs)
    const sent = mockPush()
    const init = await (await startUpload()).json() as { id: string }
    await uploadObject(init.id, 'media')
    await uploadObject(init.id, 'preview')
    expect(sent).toHaveLength(0)
    expect((await as(sessions.a, `/api/uploads/${init.id}/finalize`, { method: 'POST' })).status).toBe(200)
    expect((await as(sessions.a, `/api/uploads/${init.id}/finalize`, { method: 'POST' })).status).toBe(200)
    expect(sent).toHaveLength(1)
    expect(await theirs.read(sent[0].body)).toEqual({ type: 'memory' })
  })

  it('notifies when a new Little Us chat is written, not when the current one is reused', async () => {
    const theirs = await device('theirs')
    await subscribe(sessions.b, theirs)
    const chat = {
      summary: 'They plan a picnic.',
      messages: Array.from({ length: 6 }, (_, index) => ({ speaker: index % 2 ? 'mr-nair' : 'ash', text: `Line ${index}`, motion: 'talk' })),
    }
    const sent = mockPush(201, () => Response.json({ choices: [{ message: { content: JSON.stringify(chat) } }] }))
    const ai = { OPENAI_API_KEY: 'test-key', OPENAI_MODEL: 'test-model' }
    expect((await as(sessions.a, '/api/little-us/profile', body('PUT', { text: 'Ash and Mr. Nair love picnics.' }), ai)).status).toBe(200)
    expect(await (await as(sessions.a, '/api/little-us/chat', body('POST', {}), ai)).json()).toMatchObject({ fresh: true })
    expect(await (await as(sessions.b, '/api/little-us/chat', body('POST', {}), ai)).json()).toMatchObject({ fresh: false })
    expect(sent).toHaveLength(1)
    expect(await theirs.read(sent[0].body)).toEqual({ type: 'chat' })
  })

  it('removes subscriptions the push service reports gone and keeps them on other failures', async () => {
    const theirs = await device('theirs')
    await subscribe(sessions.b, theirs)
    const count = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').first<{ n: number }>())!.n
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mockPush(500)
    await as(sessions.a, '/api/notes', body('POST', { text: 'One' }))
    expect(await count()).toBe(1)
    mockPush(410)
    await as(sessions.a, '/api/notes', body('POST', { text: 'Two' }))
    expect(await count()).toBe(0)
  })

  it('never notifies logged-out, expired, or pre-rotation sessions', async () => {
    const [b, c, d] = [await device('b'), await device('c'), await device('d')]
    await subscribe(sessions.b, b)
    await addSession(sessions.c)
    await subscribe(sessions.c, c)
    await addSession('e'.repeat(64))
    await subscribe('e'.repeat(64), d)
    expect((await as(sessions.b, '/api/logout', { method: 'POST' })).status).toBe(200)
    await env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').bind(Date.now() - 1, await hex(sessions.c)).run()
    await env.DB.prepare('UPDATE sessions SET auth_version = ? WHERE token_hash = ?').bind('old', await hex('e'.repeat(64))).run()
    const sent = mockPush()
    await as(sessions.a, '/api/notes', body('POST', { text: 'Anyone there?' }))
    expect(sent).toHaveLength(0)
    await cleanup(env)
    const { results } = await env.DB.prepare('SELECT endpoint FROM push_subscriptions').all()
    expect(results).toEqual([{ endpoint: d.endpoint }])
  })

  it('lets a device turn notifications off', async () => {
    const theirs = await device('theirs')
    await subscribe(sessions.b, theirs)
    expect((await as(sessions.a, '/api/push/subscription', body('DELETE', { endpoint: theirs.endpoint }))).status).toBe(204)
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').first()).toEqual({ n: 1 })
    expect((await as(sessions.b, '/api/push/subscription', body('DELETE', { endpoint: theirs.endpoint }))).status).toBe(204)
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').first()).toEqual({ n: 0 })
  })
})
