import type { WallItem } from '../shared/media'

export type GallerySize = { width: number; height: number; gap: number }
type TileSpan = { left: number; width: number }
export type GalleryTile = TileSpan & { item: WallItem; top: number; height: number; order: number }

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

export function galleryTileWindow(spans: readonly TileSpan[], viewport: number, scrollLeft: number, focused: number) {
  const count = spans.length
  if (!count) return []
  let first = spans.findIndex(span => span.left + span.width > scrollLeft)
  if (first < 0) first = count - 1
  let end = spans.findIndex(span => span.left >= scrollLeft + viewport)
  if (end < 0) end = count
  first = Math.max(0, first - 1)
  end = Math.min(count, Math.max(end, first + 1) + 1)
  const indices = Array.from({ length: end - first }, (_, index) => first + index)
  if (focused >= 0 && focused < count) {
    if (focused < first) indices.unshift(focused)
    if (focused >= end) indices.push(focused)
  }
  return indices
}

export function galleryRows(items: readonly WallItem[], { height, gap }: Pick<GallerySize, 'height' | 'gap'>) {
  const rows: [GalleryTile[], GalleryTile[]] = [[], []]
  const ends = [0, 0]
  const rowHeight = (height - gap) / 2
  for (const [order, item] of items.entries()) {
    const lane = ends[0] <= ends[1] ? 0 : 1
    const row = rows[lane]
    const left = ends[lane] + (row.length ? gap : 0)
    const room = ends[1 - lane] - left
    const width = item.kind === 'note'
      ? Math.min(rowHeight * 16 / 9, Math.max(rowHeight * 0.6, room > 0 ? room : rowHeight * 0.8))
      : rowHeight * ((item.width || 1) / (item.height || 1))
    row.push({ item, left, width, top: lane * (rowHeight + gap), height: rowHeight, order })
    ends[lane] = left + width
  }
  return rows
}
