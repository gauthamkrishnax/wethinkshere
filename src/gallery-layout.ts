import { computeRowsLayout } from 'react-photo-album'
import type { MediaItem } from '../shared/media'

export type GallerySize = { width: number; height: number; gap: number }
type GalleryRow = { items: MediaItem[]; width: number; height: number; columns: string }

export function shuffleMemories(items: readonly MediaItem[]) {
  const shuffled = [...items]
  for (let index = shuffled.length - 1; index > 0; index--) {
    const swap = Math.floor(Math.random() * (index + 1))
    const item = shuffled[index]
    shuffled[index] = shuffled[swap]
    shuffled[swap] = item
  }
  return shuffled
}

export function galleryPageWindow(count: number, { width, gap }: GallerySize, scrollLeft: number, focused: number | null) {
  if (!count) return []
  const stride = width + gap
  const offset = Math.min(Math.max(0, scrollLeft), (count - 1) * stride)
  const first = Math.max(0, Math.floor(offset / stride) - 1)
  const end = Math.min(count, Math.ceil((offset + width) / stride) + 1)
  const indices = Array.from({ length: end - first }, (_, index) => first + index)
  if (focused !== null && focused >= 0 && focused < count) {
    if (focused < first) indices.unshift(focused)
    if (focused >= end) indices.push(focused)
  }
  return indices
}

export function galleryPages(items: MediaItem[], { width, height, gap }: GallerySize) {
  const pages: GalleryRow[][] = []
  if (!items.length) return pages
  const narrow = width <= 600
  const photos = items.map(item => ({
    item, src: item.previewUrl, width: item.width || 1, height: item.height || 1,
  }))
  const targetHeight = Math.min(height / 2, width / (narrow ? 2 : 5))
  const layout = computeRowsLayout(photos, gap, 0, width, targetHeight, 1, narrow ? 3 : 8)
  if (!layout) return undefined

  let pageHeight = 0
  for (const { photos: track } of layout.tracks) {
    const naturalHeight = track[0].height
    const rowHeight = Math.min(height, naturalHeight)
    const rowGaps = gap * (track.length - 1)
    const scale = rowHeight / naturalHeight
    const row = {
      items: track.map(({ photo }) => photo.item),
      width: (width - rowGaps) * scale + rowGaps,
      height: rowHeight,
      columns: track.map(tile => `${tile.width * scale}px`).join(' '),
    }
    const page = pages.at(-1)
    if (page && pageHeight + gap + rowHeight <= height) {
      page.push(row)
      pageHeight += gap + rowHeight
    } else {
      pages.push([row])
      pageHeight = rowHeight
    }
  }
  return pages
}
