import { isPhotoMime, isVideoMime, PHOTO_LIMIT, VIDEO_LIMIT, type MediaItem, type UploadStatus, type WallItem } from '../shared/media'
import type { Env, MediaRow } from './env'
import { HttpError, json, readJson } from './http'
import { purgeDeleting } from './cleanup'
import { serveObject, storeObject, uploadHeaders } from './objects'
import { noteItem } from './notes'
import type { Notify } from './push'

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

interface CatalogueNoteRow {
  id: string
  text: string
  created_at: number
}

function caption(value: unknown): string {
  if (typeof value !== 'string' || value.length > 500) throw new HttpError(400, 'Captions must be 500 characters or fewer.')
  return value.trim()
}

function item(row: MediaRow): MediaItem {
  return {
    id: row.id, kind: row.kind, mime: row.mime, filename: row.filename, size: row.size,
    width: row.width, height: row.height, duration: row.duration, caption: row.caption,
    createdAt: row.created_at, url: `/api/media/${row.id}/file`, previewUrl: `/api/media/${row.id}/preview`,
  }
}

function status(row: MediaRow): UploadStatus {
  return {
    id: row.id, state: row.state, mediaUploaded: row.media_key !== null,
    previewUploaded: row.preview_key !== null, uploading: row.upload_token !== null,
  }
}

async function find(env: Env, id: string): Promise<MediaRow> {
  if (!uuid.test(id)) throw new HttpError(404, 'This memory does not exist.')
  const row = await env.DB.prepare('SELECT * FROM media WHERE id = ?').bind(id).first<MediaRow>()
  if (!row) throw new HttpError(404, 'This memory does not exist.')
  return row
}

async function initiate(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request)
  if (typeof body.requestKey !== 'string' || !uuid.test(body.requestKey)) throw new HttpError(400, 'A valid upload request key is required.')
  if (body.kind !== 'photo' && body.kind !== 'video') throw new HttpError(400, 'Choose a photo or video.')
  if (body.kind === 'photo' ? !isPhotoMime(body.mime) : !isVideoMime(body.mime)) {
    throw new HttpError(415, 'Use JPEG, PNG, WebP, MP4, or WebM media.')
  }
  if (!whole(body.size)) throw new HttpError(400, 'Choose a non-empty file.')
  if (body.size > (body.kind === 'photo' ? PHOTO_LIMIT : VIDEO_LIMIT)) throw new HttpError(413, 'The selected file exceeds the upload size limit.')
  if (!whole(body.width) || !whole(body.height) || body.width > 32768 || body.height > 32768) {
    throw new HttpError(400, 'The media dimensions are invalid.')
  }
  if (body.kind === 'video' && (typeof body.duration !== 'number' || !Number.isFinite(body.duration) || body.duration <= 0)) {
    throw new HttpError(400, 'The video duration is invalid.')
  }
  if (typeof body.filename !== 'string' || body.filename.length === 0 || body.filename.length > 200 ||
      Array.from(body.filename).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
    throw new HttpError(400, 'Use a filename of 1-200 characters without control characters.')
  }
  const text = caption(body.caption ?? '')
  const duration = body.kind === 'video' ? body.duration : null
  const inserted = await env.DB.prepare(
    `INSERT INTO media (id, request_key, kind, mime, filename, size, width, height, duration, caption, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(request_key) DO NOTHING`,
  ).bind(crypto.randomUUID(), body.requestKey, body.kind, body.mime, body.filename, body.size,
    body.width, body.height, duration, text, Date.now()).run()
  const row = await env.DB.prepare('SELECT * FROM media WHERE request_key = ?').bind(body.requestKey).first<MediaRow>()
  if (!row) throw new HttpError(503, 'Could not create the upload. Please retry.')
  if (row.state === 'deleting' || row.kind !== body.kind || row.mime !== body.mime ||
      row.filename !== body.filename || row.size !== body.size || row.width !== body.width ||
      row.height !== body.height || row.duration !== duration) {
    throw new HttpError(409, 'This upload key already belongs to a different file. Start a new upload.')
  }
  return json(status(row), inserted.meta.changes ? 201 : 200)
}

async function upload(request: Request, env: Env, row: MediaRow, role: 'media' | 'preview'): Promise<Response> {
  if (row.state !== 'pending') throw new HttpError(409, 'This upload is no longer pending.')
  const { size, type } = uploadHeaders(request, row, role)
  const column = role === 'media' ? 'media_key' : 'preview_key'
  if (row[column]) return json({ uploaded: true })
  const token = crypto.randomUUID()
  const key = `media/${row.id}/${role}/${token}`
  const claimed = await env.DB.prepare(
    `UPDATE media SET upload_token = ?, upload_key = ?
     WHERE id = ? AND state = 'pending' AND upload_token IS NULL AND ${column} IS NULL`,
  ).bind(token, key, row.id).run()
  if (!claimed.meta.changes) throw new HttpError(409, 'Another upload is in progress. Wait for it to finish or cancel this memory.')
  try {
    await storeObject(request, env, key, row.id, role, size, type)
    const attached = await env.DB.prepare(
      `UPDATE media SET ${column} = ?, upload_token = NULL, upload_key = NULL
       WHERE id = ? AND state = 'pending' AND upload_token = ?`,
    ).bind(key, row.id, token).run()
    if (!attached.meta.changes) throw new HttpError(409, 'This upload was cancelled or expired.')
  } catch (error) {
    // A failed D1 response may still mean attachment committed. Revoke the
    // original claim atomically before deleting; an attached/ready object must
    // survive. If this outcome is also unknown, leave it for reconciliation.
    const cleanupToken = crypto.randomUUID()
    const owned = await env.DB.prepare(
      `UPDATE media SET upload_token = ? WHERE id = ? AND state = 'pending'
       AND upload_token = ? AND upload_key = ?`,
    ).bind(cleanupToken, row.id, token, key).run()
    if (owned.meta.changes) {
      await env.MEDIA.delete(key)
      await env.DB.prepare('UPDATE media SET upload_token = NULL, upload_key = NULL WHERE id = ? AND upload_token = ?')
        .bind(row.id, cleanupToken).run()
    }
    throw error
  }
  return json({ uploaded: true })
}

async function finalize(env: Env, row: MediaRow, notify: Notify): Promise<Response> {
  if (row.state === 'ready') return json(item(row))
  if (row.state !== 'pending' || !row.media_key || !row.preview_key || row.upload_token) {
    throw new HttpError(409, 'Finish uploading the media and preview before publishing.')
  }
  const [media, preview] = await Promise.all([env.MEDIA.head(row.media_key), env.MEDIA.head(row.preview_key)])
  if (!media || !preview || media.size !== row.size || media.httpMetadata?.contentType !== row.mime ||
      media.customMetadata?.validated !== '1' || preview.customMetadata?.validated !== '1' ||
      preview.size > 1_000_000 || !isPhotoMime(preview.httpMetadata?.contentType)) {
    throw new HttpError(409, 'The uploaded objects are incomplete or invalid. Retry the upload.')
  }
  const result = await env.DB.prepare(
    `UPDATE media SET state = 'ready' WHERE id = ? AND state = 'pending'
     AND upload_token IS NULL AND media_key = ? AND preview_key = ?`,
  ).bind(row.id, row.media_key, row.preview_key).run()
  if (!result.meta.changes) {
    const latest = await find(env, row.id)
    if (latest.state !== 'ready') throw new HttpError(409, 'This upload changed. Refresh its status before retrying.')
    return json(item(latest))
  }
  notify('memory')
  return json(item(row))
}

async function catalogue(request: Request, env: Env): Promise<Response> {
  const params = new URL(request.url).searchParams
  const limit = Number(params.get('limit') ?? 24)
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new HttpError(400, 'Page size must be between 1 and 50.')
  let cursorTime: number | undefined
  let cursorId = ''
  let cursorSource = ''
  const cursor = params.get('cursor')
  if (cursor) {
    let decoded: unknown
    try { decoded = JSON.parse(atob(cursor)) } catch (error) {
      if (error instanceof SyntaxError || error instanceof DOMException) throw new HttpError(400, 'The page cursor is invalid.')
      throw error
    }
    if (!Array.isArray(decoded) || (decoded.length !== 2 && decoded.length !== 3) ||
        !whole(decoded[0]) || typeof decoded[1] !== 'string' || !uuid.test(decoded[1]) ||
        (decoded.length === 3 && decoded[2] !== 'media' && decoded[2] !== 'note')) {
      throw new HttpError(400, 'The page cursor is invalid.')
    }
    cursorTime = decoded[0]
    cursorId = decoded[1]
    cursorSource = decoded[2] ?? 'media'
  }
  const [media, notes] = await Promise.all([
    env.DB.prepare(cursorTime === undefined
      ? "SELECT * FROM media WHERE state = 'ready' ORDER BY created_at DESC, id DESC LIMIT ?"
      : `SELECT * FROM media WHERE state = 'ready' AND
         (created_at < ? OR (created_at = ? AND (id < ? OR (id = ? AND 'media' < ?))))
         ORDER BY created_at DESC, id DESC LIMIT ?`)
      .bind(...(cursorTime === undefined
        ? [limit + 1]
        : [cursorTime, cursorTime, cursorId, cursorId, cursorSource, limit + 1]))
      .all<MediaRow>(),
    env.DB.prepare(cursorTime === undefined
      ? 'SELECT id, text, created_at FROM notes ORDER BY created_at DESC, id DESC LIMIT ?'
      : `SELECT id, text, created_at FROM notes WHERE
         (created_at < ? OR (created_at = ? AND (id < ? OR (id = ? AND 'note' < ?))))
         ORDER BY created_at DESC, id DESC LIMIT ?`)
      .bind(...(cursorTime === undefined
        ? [limit + 1]
        : [cursorTime, cursorTime, cursorId, cursorId, cursorSource, limit + 1]))
      .all<CatalogueNoteRow>(),
  ])
  const source = (entry: WallItem) => entry.kind === 'note' ? 'note' : 'media'
  const compare = (left: WallItem, right: WallItem) =>
    right.createdAt - left.createdAt ||
    (left.id < right.id ? 1 : left.id > right.id ? -1 : 0) ||
    (source(left) < source(right) ? 1 : source(left) > source(right) ? -1 : 0)
  const combined: WallItem[] = [...media.results.map(item), ...notes.results.map(noteItem)].sort(compare)
  const page = combined.slice(0, limit)
  const last = page.at(-1)
  return json({
    items: page,
    nextCursor: combined.length > limit && last
      ? btoa(JSON.stringify([last.createdAt, last.id, source(last)]))
      : null,
  })
}

export async function mediaRoute(request: Request, env: Env, notify: Notify): Promise<Response> {
  const path = new URL(request.url).pathname
  if (path === '/api/uploads' && request.method === 'POST') return initiate(request, env)
  if (path === '/api/media' && request.method === 'GET') return catalogue(request, env)
  const uploadPath = /^\/api\/uploads\/([^/]+)(?:\/(media|preview|finalize))?$/.exec(path)
  if (uploadPath) {
    const id = uploadPath[1]
    const role = uploadPath[2]
    if (!role && request.method === 'DELETE') {
      if (!uuid.test(id)) throw new HttpError(404, 'This upload does not exist.')
      await env.DB.prepare("UPDATE media SET state = 'deleting' WHERE id = ? AND state = 'pending'").bind(id).run()
      const current = await env.DB.prepare('SELECT state FROM media WHERE id = ?').bind(id).first<{ state: string }>()
      if (current?.state === 'ready') throw new HttpError(409, 'This memory is already published. Close this panel and use the wall to manage it.')
      if (current?.state === 'deleting') await purgeDeleting(env, id)
      return json({ cancelled: true })
    }
    const row = await find(env, id)
    if (!role && request.method === 'GET') return json(status(row))
    if ((role === 'media' || role === 'preview') && request.method === 'PUT') return upload(request, env, row, role)
    if (role === 'finalize' && request.method === 'POST') return finalize(env, row, notify)
  }
  const mediaPath = /^\/api\/media\/([^/]+)(?:\/(file|preview))?$/.exec(path)
  if (mediaPath) {
    const [, id, role] = mediaPath
    if (!uuid.test(id)) throw new HttpError(404, 'This memory does not exist.')
    if (!role && request.method === 'DELETE') {
      await env.DB.prepare("UPDATE media SET state = 'deleting' WHERE id = ?").bind(id).run()
      await purgeDeleting(env, id)
      return json({ deleted: true })
    }
    const row = await find(env, id)
    if (row.state !== 'ready') throw new HttpError(404, 'This memory is not available.')
    if (role && ['GET', 'HEAD'].includes(request.method)) return serveObject(request, env, row, role === 'preview')
    if (!role && request.method === 'PATCH') {
      const text = caption((await readJson(request)).caption)
      const updated = await env.DB.prepare("UPDATE media SET caption = ? WHERE id = ? AND state = 'ready'").bind(text, id).run()
      if (!updated.meta.changes) throw new HttpError(409, 'This memory changed. Refresh before editing.')
      return json(item({ ...row, caption: text }))
    }
  }
  throw new HttpError(404, 'This endpoint does not exist.')
}
