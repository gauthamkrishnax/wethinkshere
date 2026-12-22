import type { MediaKind, MediaMime } from '../shared/media'

export interface Env {
  DB: D1Database
  MEDIA: R2Bucket
  ASSETS: Fetcher
  LOGIN_LIMITER: RateLimit
  PASSWORD_VERIFIER: string
  PASSWORD_HINT?: string
  OPENAI_API_KEY?: string
  OPENAI_MODEL?: string
  LITTLE_US_DEV_REGENERATE?: string
  VAPID_PUBLIC_KEY?: string
  VAPID_PRIVATE_KEY?: string
  VAPID_SUBJECT?: string
}

export interface MediaRow {
  id: string
  request_key: string
  kind: MediaKind
  mime: MediaMime
  filename: string
  size: number
  width: number
  height: number
  duration: number | null
  caption: string
  created_at: number
  state: 'pending' | 'ready' | 'deleting'
  media_key: string | null
  preview_key: string | null
  upload_token: string | null
  upload_key: string | null
}
