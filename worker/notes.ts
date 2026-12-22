import { countNoteCharacters, NOTE_LIMIT, type NoteItem } from '../shared/media'
import type { Env } from './env'
import { HttpError, json, readJson } from './http'
import type { Notify } from './push'

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i

interface NoteRow {
  id: string
  text: string
  created_at: number
}

function noteText(value: unknown): string {
  if (typeof value !== 'string') throw new HttpError(400, 'Write a note before saving.')
  const text = value.trim()
  if (!text || countNoteCharacters(text) > NOTE_LIMIT) {
    throw new HttpError(400, `Notes need a little something and can be up to ${NOTE_LIMIT} characters.`)
  }
  return text
}

export function noteItem(row: NoteRow): NoteItem {
  return { kind: 'note', id: row.id, text: row.text, createdAt: row.created_at }
}

async function findNote(env: Env, id: string): Promise<NoteRow> {
  if (!uuid.test(id)) throw new HttpError(404, 'This note does not exist.')
  const row = await env.DB.prepare('SELECT id, text, created_at FROM notes WHERE id = ?')
    .bind(id).first<NoteRow>()
  if (!row) throw new HttpError(404, 'This note does not exist.')
  return row
}

async function createNote(request: Request, env: Env, notify: Notify): Promise<Response> {
  const text = noteText((await readJson(request)).text)
  const row: NoteRow = { id: crypto.randomUUID(), text, created_at: Date.now() }
  await env.DB.prepare('INSERT INTO notes (id, text, created_at) VALUES (?, ?, ?)')
    .bind(row.id, row.text, row.created_at).run()
  notify('memory')
  return json(noteItem(row), 201)
}

async function updateNote(request: Request, env: Env, id: string): Promise<Response> {
  const text = noteText((await readJson(request)).text)
  if (!uuid.test(id)) throw new HttpError(404, 'This note does not exist.')
  const result = await env.DB.prepare('UPDATE notes SET text = ? WHERE id = ?').bind(text, id).run()
  if (!result.meta.changes) throw new HttpError(404, 'This note does not exist.')
  return json(noteItem(await findNote(env, id)))
}

async function deleteNote(env: Env, id: string): Promise<Response> {
  if (!uuid.test(id)) throw new HttpError(404, 'This note does not exist.')
  const result = await env.DB.prepare('DELETE FROM notes WHERE id = ?').bind(id).run()
  if (!result.meta.changes) throw new HttpError(404, 'This note does not exist.')
  return json({ deleted: true })
}

export async function notesRoute(request: Request, env: Env, notify: Notify): Promise<Response> {
  const path = new URL(request.url).pathname
  if (path === '/api/notes' && request.method === 'POST') return createNote(request, env, notify)

  const match = /^\/api\/notes\/([^/]+)$/.exec(path)
  if (match && request.method === 'PATCH') return updateNote(request, env, match[1])
  if (match && request.method === 'DELETE') return deleteNote(env, match[1])

  throw new HttpError(404, 'This endpoint does not exist.')
}
