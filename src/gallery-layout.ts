import { computeRowsLayout } from 'react-photo-album'
import type { WallItem } from '../shared/media'

export type GallerySize = { width: number; height: number; gap: number }
type GalleryRow = { items: WallItem[]; width: number; height: number; columns: string }
export type GalleryPage = { rows: GalleryRow[]; width: number }
export type PageSpan = { left: number; width: number }
type Track = { items: WallItem[]; widths: number[]; height: number }

export function shuffleMemories(items: readonly WallItem[]) {
  const shuffled = [...items]
  for (let index = shuffled.length - 1; index > 0; index--) {
    const swap = Math.floor(Math.random() * (index + 1))
    const item = shuffled[index]
    shuffled[index] = shuffled[swap]
    shuffled[swap] = item
  }
  return shuffled
}

export function galleryPageWindow(spans: readonly PageSpan[], viewport: number, scrollLeft: number, focused: number | null) {
  const count = spans.length
  if (!count) return []
  let first = spans.findIndex(span => span.left + span.width > scrollLeft)
  if (first < 0) first = count - 1
  let end = spans.findIndex(span => span.left >= scrollLeft + viewport)
  if (end < 0) end = count
  first = Math.max(0, first - 1)
  end = Math.min(count, Math.max(end, first + 1) + 1)
  const indices = Array.from({ length: end - first }, (_, index) => first + index)
  if (focused !== null && focused >= 0 && focused < count) {
    if (focused < first) indices.unshift(focused)
    if (focused >= end) indices.push(focused)
  }
  return indices
}

export function galleryPages(items: WallItem[], { width, height, gap }: GallerySize): GalleryPage[] | undefined {
  if (!items.length) return []
  const narrow = width <= 600
  const photos = items.map(item => item.kind === 'note'
    ? { item, src: '', width: 4, height: 5 }
    : { item, src: item.previewUrl, width: item.width || 1, height: item.height || 1 })
  const maxRowHeight = (height - gap) / 2
  const targetHeight = Math.min(maxRowHeight, width / (narrow ? 2 : 5))
  const layout = computeRowsLayout(photos, gap, 0, width, targetHeight, 1, narrow ? 3 : 8)
  if (!layout) return undefined

  const laidOutRows = layout.tracks.map(track => track.photos)
  if (laidOutRows.length === 1 && items.length > 1) {
    const row = laidOutRows[0]
    const split = Math.ceil(row.length / 2)
    laidOutRows.splice(0, 1, row.slice(0, split), row.slice(split))
  }
  const tracks: Track[] = laidOutRows.map(track => {
    const naturalHeight = track[0].height
    const rowHeight = Math.min(maxRowHeight, naturalHeight)
    const scale = rowHeight / naturalHeight
    return { items: track.map(({ photo }) => photo.item), widths: track.map(tile => tile.width * scale), height: rowHeight }
  })
  // Factor that stretches a set of rows to exactly fill the page height.
  const fill = (rows: Track[]) => (height - gap * (rows.length - 1)) / rows.reduce((sum, row) => sum + row.height, 0)
  const groups: Track[][] = []
  let current: Track[] = []
  for (const [index, track] of tracks.entries()) {
    const joined = [...current, track]
    // Group rows so the stretch stays closest to 1, keeping photos near their laid-out size.
    if (current.length >= 2 && index < tracks.length - 1 &&
      !(fill(joined) > 0 && Math.abs(Math.log(fill(joined))) < Math.abs(Math.log(fill(current))))) {
      groups.push(current)
      current = [track]
    } else {
      current = joined
    }
  }
  if (current.length) groups.push(current)

  return groups.map(group => {
    let availableHeight = height - gap * (group.length - 1)
    let naturalHeight = group.reduce((sum, track) => sum + track.height, 0)
    // Redistribute height from capped rows without changing the order of the tiles.
    if (group.length > 2) {
      for (const rowHeight of group.map(track => track.height).sort((a, b) => b - a)) {
        if (rowHeight * availableHeight / naturalHeight <= maxRowHeight) break
        availableHeight -= maxRowHeight
        naturalHeight -= rowHeight
      }
    }
    const rows = group.map(track => {
      const rowHeight = group.length <= 2 ? maxRowHeight : Math.min(maxRowHeight, track.height * availableHeight / naturalHeight)
      const widths = track.widths.map(tile => tile * (rowHeight / track.height))
      return {
        items: track.items,
        width: widths.reduce((sum, tile) => sum + tile, gap * (widths.length - 1)),
        height: rowHeight,
        columns: widths.map(tile => `${tile}px`).join(' '),
      }
    })
    return { rows, width: Math.max(...rows.map(row => row.width)) }
  })
}
