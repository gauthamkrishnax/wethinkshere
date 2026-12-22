import { expect, it, vi } from 'vitest'
import type { MediaItem, NoteItem } from '../shared/media'
import { galleryRows, galleryTileWindow, shuffleMemories } from '../src/gallery-layout'

function photo(id: string, width: number, height: number): MediaItem {
  return {
    id, width, height, kind: 'photo', mime: 'image/jpeg', filename: `${id}.jpg`,
    size: 2000, duration: null, caption: '', createdAt: 0,
    url: `/media/${id}`, previewUrl: `/media/${id}/preview`,
  }
}

it('shuffles a batch without mutating its catalogue order', () => {
  const random = vi.spyOn(Math, 'random').mockReturnValue(0)
  const first = photo('first', 1200, 900)
  const second = photo('second', 900, 1200)
  const third = photo('third', 1920, 1080)
  const items = [first, second, third]

  try {
    expect(shuffleMemories(items)).toEqual([second, third, first])
    expect(items).toEqual([first, second, third])
  } finally {
    random.mockRestore()
  }
})

it('keeps an 8px gap throughout both rows, even with uneven photos and notes', () => {
  const note: NoteItem = { kind: 'note', id: 'note', text: 'Just us', createdAt: 1 }
  const items = [
    photo('landscape', 1200, 900), photo('portrait', 900, 1200),
    photo('wide', 1920, 1080), note, photo('square', 1000, 1000),
    photo('panorama', 2800, 900), photo('daylight', 1400, 900),
    photo('sunset', 2000, 900), photo('night', 1600, 900),
    photo('last', 900, 1200),
  ]
  const rows = galleryRows(items, { height: 700, gap: 8 })
  expect(rows.flat().sort((a, b) => a.order - b.order).map(tile => tile.item)).toEqual(items)
  for (const [lane, row] of rows.entries()) {
    expect(row.length).toBeGreaterThan(1)
    expect(row[0].left).toBe(0)
    expect(row[0].top).toBe(lane === 0 ? 0 : 354)
    for (const [index, tile] of row.entries()) {
      expect(tile.height).toBe(346)
      if (tile.item.kind !== 'note') expect(tile.width / tile.height).toBeCloseTo(tile.item.width / tile.item.height)
      if (index > 0) {
        const previous = row[index - 1]
        expect(tile.left - previous.left - previous.width).toBeCloseTo(8)
      }
    }
  }
})

it('continues both rows when more memories arrive without moving existing tiles', () => {
  const first = [photo('wide', 2400, 900), photo('tall', 450, 900)]
  const next = [photo('more', 1200, 900), photo('another', 1000, 800)]
  const size = { height: 600, gap: 8 }
  const before = galleryRows(first, size)
  const after = galleryRows([...first, ...next], size)

  expect(after.map(row => row.slice(0, 1))).toEqual(before)
  expect(after[1][1].item).toBe(next[0])
  expect(after[1][1].left).toBeCloseTo(before[1][0].width + 8)
})

it('leaves room for an empty second row when there is only one item', () => {
  const tall = photo('tall', 600, 2400)
  const note: NoteItem = { kind: 'note', id: 'alone', text: 'Just us', createdAt: 1 }

  for (const [item, ratio] of [[tall, 1 / 4], [note, 4 / 5]] as const) {
    const [top, bottom] = galleryRows([item], { height: 600, gap: 8 })
    expect(bottom).toEqual([])
    expect(top.map(tile => tile.item)).toEqual([item])
    expect(top[0].height).toBe(296)
    expect(top[0].width).toBeCloseTo(296 * ratio)
  }
})

it('lets a note close a width difference without cropping the photo', () => {
  const note: NoteItem = { kind: 'note', id: 'note', text: 'Just us', createdAt: 1 }
  const image = photo('image', 1200, 900)
  const [[picture], [card]] = galleryRows([image, note], { height: 600, gap: 8 })

  expect(picture.width / picture.height).toBeCloseTo(4 / 3)
  expect(card.width).toBeCloseTo(picture.width)
})

it('keeps cards readable beside unusually narrow media without cropping the photo', () => {
  const note: NoteItem = { kind: 'note', id: 'note-1', text: 'Our rainy walk', createdAt: 1 }
  const tall = photo('tall', 300, 1200)
  const [[picture], [card]] = galleryRows([tall, note], { height: 600, gap: 8 })
  expect(picture.width / picture.height).toBeCloseTo(1 / 4)
  expect(card.width / card.height).toBeGreaterThan(1 / 2)
  expect(card.width / card.height).toBeLessThan(4 / 5)
})

it('keeps only visible tiles, their neighbors, and a focused tile mounted', () => {
  const uniform = Array.from({ length: 100 }, (_, index) => ({ left: index * 398, width: 390 }))
  expect(galleryTileWindow(uniform, 390, 0, -1)).toEqual([0, 1])
  expect(galleryTileWindow(uniform, 390, 398 * 50 + 195, 3)).toEqual([3, 49, 50, 51, 52])
  expect(galleryTileWindow(uniform, 390, 398 * 99, -1)).toEqual([98, 99])
  expect(galleryTileWindow([], 390, 0, -1)).toEqual([])
})

it('mounts tiles of different widths by where they actually sit', () => {
  const spans = [{ left: 0, width: 900 }, { left: 908, width: 300 }, { left: 1216, width: 500 }, { left: 1724, width: 400 }]
  expect(galleryTileWindow(spans, 400, 0, -1)).toEqual([0, 1])
  expect(galleryTileWindow(spans, 400, 1000, -1)).toEqual([0, 1, 2, 3])
  expect(galleryTileWindow(spans, 400, 2000, -1)).toEqual([2, 3])
})
