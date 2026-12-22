import type { Env, MediaRow } from './env'

export async function purgeDeleting(env: Env, id: string): Promise<void> {
  const row = await env.DB.prepare("SELECT * FROM media WHERE id = ? AND state = 'deleting'").bind(id).first<MediaRow>()
  if (!row) return
  const keys = [row.media_key, row.preview_key, row.upload_key].filter((key): key is string => key !== null)
  if (keys.length) await env.MEDIA.delete(keys)
  await env.DB.prepare("DELETE FROM media WHERE id = ? AND state = 'deleting'").bind(id).run()
}

export async function cleanup(env: Env): Promise<void> {
  const now = Date.now()
  const cutoff = now - 24 * 60 * 60 * 1000
  await env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now).run()
  await env.DB.prepare('DELETE FROM push_subscriptions WHERE session_hash NOT IN (SELECT token_hash FROM sessions)').run()
  // Claim stale records before touching R2 so concurrent finalization cannot win.
  await env.DB.prepare("UPDATE media SET state = 'deleting' WHERE state = 'pending' AND created_at < ?").bind(cutoff).run()
  const deleting = await env.DB.prepare("SELECT id FROM media WHERE state = 'deleting' LIMIT 100").all<{ id: string }>()
  for (const { id } of deleting.results) await purgeDeleting(env, id)
  let cursor: string | undefined
  do {
    const page = await env.MEDIA.list({ prefix: 'media/', cursor, limit: 100 })
    for (const object of page.objects) {
      if (object.uploaded.getTime() >= cutoff) continue
      const owner = await env.DB.prepare(
        'SELECT id FROM media WHERE media_key = ? OR preview_key = ? OR upload_key = ? LIMIT 1',
      ).bind(object.key, object.key, object.key).first()
      // Unique attempt keys are never reattached later. This also catches a
      // streaming upload that finished after its pending record was deleted.
      if (!owner) await env.MEDIA.delete(object.key)
    }
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
}
