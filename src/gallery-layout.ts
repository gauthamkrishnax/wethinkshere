import type { WallItem } from '../shared/media'

export type GallerySize = { width: number; height: number; gap: number }
type TileSpan = { left: number; width: number }
export type GalleryTile = TileSpan & { item: WallItem; top: number; height: number }
type GalleryRect = TileSpan & { top: number; height: number }
type GalleryStack = TileSpan & { tiles: GalleryTile[]; lead?: GalleryRect }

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

// A lead tile (with its width-to-height ratio) sits under the first memory in the first stack.
export function galleryStacks(batches: readonly (readonly WallItem[])[], { height, gap }: Pick<GallerySize, 'height' | 'gap'>, leadRatio?: number) {
  const stacks: GalleryStack[] = []
  const maxTileHeight = (height - gap) / 2
  let left = 0
  let leadPending = leadRatio !== undefined

  function place(items: readonly WallItem[], withLead: boolean) {
    const count = items.length + (withLead ? 1 : 0)
    const mediaRatios = items.flatMap(item => item.kind === 'note' ? [] : [(item.width || 1) / (item.height || 1)])
    const noteRatio = mediaRatios.length
      ? Math.min(16 / 9, Math.max(0.6, mediaRatios.length / mediaRatios.reduce((sum, ratio) => sum + 1 / ratio, 0)))
      : 0.8
    let mediaIndex = 0
    const ratios = items.map(item => item.kind === 'note' ? noteRatio : mediaRatios[mediaIndex++])
    if (withLead) ratios.push(leadRatio!)
    // At a shared width the tile heights add up to width times the sum of inverse ratios.
    const fillWidth = (height - (count - 1) * gap) / ratios.reduce((sum, ratio) => sum + 1 / ratio, 0)
    const width = Math.min(fillWidth, maxTileHeight * Math.min(...ratios))
    let top = 0
    const tiles = items.map((item, index) => {
      const tileHeight = width / ratios[index]
      const tile = { item, left, top, width, height: tileHeight }
      top += tileHeight + gap
      return tile
    })
    const stack: GalleryStack = { left, width, tiles }
    if (withLead) stack.lead = { left, top, width, height: width / leadRatio! }
    stacks.push(stack)
    left += width + gap
  }

  // Keep batch boundaries so appending a page never repacks existing tiles.
  for (const batch of batches) {
    for (let start = 0; start < batch.length;) {
      const remaining = batch.length - start
      const prefersThree = stacks.length % 2 === 1 && remaining >= 5
      const count = leadPending ? 1
        : height > 2 * gap && (remaining === 3 || prefersThree) ? 3 : Math.min(2, remaining)
      place(batch.slice(start, start + count), leadPending)
      leadPending = false
      start += count
    }
  }
  if (leadPending) place([], true)
  return stacks
}
