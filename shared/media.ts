export const PHOTO_LIMIT = 25_000_000
export const VIDEO_LIMIT = 80_000_000
export const PREVIEW_LIMIT = 1_000_000
export const NOTE_LIMIT = 280
export const PHOTO_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const
export const VIDEO_MIMES = ['video/mp4', 'video/webm'] as const
export type PhotoMime = typeof PHOTO_MIMES[number]
export type VideoMime = typeof VIDEO_MIMES[number]
export type MediaMime = PhotoMime | VideoMime
export type MediaKind = 'photo' | 'video'

export interface MediaItem {
  id: string
  kind: MediaKind
  mime: MediaMime
  filename: string
  size: number
  width: number
  height: number
  duration: number | null
  caption: string
  createdAt: number
  url: string
  previewUrl: string
}

export interface NoteItem {
  kind: 'note'
  id: string
  text: string
  createdAt: number
}

export type WallItem = MediaItem | NoteItem

export function countNoteCharacters(text: string): number {
  return Array.from(text).length
}

export function wallItemKey(item: Pick<WallItem, 'kind' | 'id'>): string {
  return `${item.kind}:${item.id}`
}

export interface Catalogue {
  items: WallItem[]
  nextCursor: string | null
}

export interface UploadStatus {
  id: string
  state: 'pending' | 'ready' | 'deleting'
  mediaUploaded: boolean
  previewUploaded: boolean
  uploading: boolean
}

export function isPhotoMime(value: unknown): value is PhotoMime {
  return PHOTO_MIMES.some(mime => mime === value)
}

export function isVideoMime(value: unknown): value is VideoMime {
  return VIDEO_MIMES.some(mime => mime === value)
}
