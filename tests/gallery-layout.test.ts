import { expect, it, vi } from 'vitest'
import type { MediaItem, NoteItem, WallItem } from '../shared/media'
import { galleryPages, galleryPageWindow, shuffleMemories } from '../src/gallery-layout'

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

function pageHeight(page: { rows: { height: number }[] }, gap: number) {
  return page.rows.reduce((height, row) => height + row.height, gap * (page.rows.length - 1))
}

it('fills rows in catalogue order and moves the next complete row to a new page', () => {
  const items = [
    photo('landscape', 1200, 900), photo('portrait', 900, 1200),
    photo('wide', 1920, 1080), photo('square', 1000, 1000),
    photo('panorama', 2400, 900), photo('daylight', 1400, 900),
    photo('sunset', 2000, 900), photo('night', 1600, 900),
    photo('last', 900, 1200),
  ]
  const pages = galleryPages(items, { width: 390, height: 430, gap: 2 })

  expect(pages?.length).toBeGreaterThan(1)
  expect(pages?.flatMap(page => page.rows).flatMap(row => row.items)).toEqual(items)
})

it('fills a populated wall with at least two uncropped rows per page', () => {
  const shapes = [[1600, 1200], [1200, 1600], [1920, 1080], [1000, 1000], [900, 1600], [2000, 900]]
  const items = Array.from({ length: 30 }, (_, index) => photo(`p${index}`, ...shapes[index % shapes.length] as [number, number]))
  const gap = 8
  const pages = galleryPages(items, { width: 412, height: 700, gap }) ?? []

  expect(pages.length).toBeGreaterThan(1)
  for (const page of pages) {
    expect(page.rows.length).toBeGreaterThanOrEqual(2)
    expect(pageHeight(page, gap)).toBeCloseTo(700)
    expect(page.width).toBeCloseTo(Math.max(...page.rows.map(row => row.width)))
    for (const row of page.rows) {
      expect(row.height).toBeLessThanOrEqual(346)
      const columns = row.columns.split(' ').map(column => Number.parseFloat(column))
      expect(columns.reduce((sum, width) => sum + width, gap * (columns.length - 1))).toBeCloseTo(row.width)
      row.items.forEach((item, index) => {
        if (item.kind !== 'note') expect(columns[index] / row.height).toBeCloseTo(item.width / item.height)
      })
    }
  }
})

it('leaves room for an empty second row when there is only one item', () => {
  const tall = photo('tall', 600, 2400)
  const note: NoteItem = { kind: 'note', id: 'alone', text: 'Just us', createdAt: 1 }

  for (const [item, ratio] of [[tall, 1 / 4], [note, 4 / 5]] as const) {
    const pages = galleryPages([item], { width: 390, height: 600, gap: 8 })
    expect(pages?.[0].rows).toHaveLength(1)
    const row = pages?.[0].rows[0]
    expect(row?.items).toEqual([item])
    expect(row?.height).toBe(296)
    expect(row?.width).toBeCloseTo(296 * ratio)
  }
})

it('puts a note and a photo on separate rows even when both fit across the desktop wall', () => {
  const note: NoteItem = { kind: 'note', id: 'note', text: 'Just us', createdAt: 1 }
  const image = photo('image', 1600, 900)
  const pages = galleryPages([note, image], { width: 1280, height: 720, gap: 8 })

  expect(pages).toHaveLength(1)
  expect(pages?.[0].rows.map(row => row.items)).toEqual([[note], [image]])
  expect(pages?.[0].rows.map(row => row.height)).toEqual([356, 356])
})

it('keeps note tiles at a fixed portrait ratio among uncropped media', () => {
  const note: NoteItem = { kind: 'note', id: 'note-1', text: 'Our rainy walk', createdAt: 1 }
  const items: WallItem[] = [photo('wide', 1600, 900), note, photo('tall', 600, 1200)]
  const pages = galleryPages(items, { width: 390, height: 600, gap: 8 }) ?? []

  expect(pages.flatMap(page => page.rows).flatMap(row => row.items.map(item => item.id)))
    .toEqual(items.map(item => item.id))
  for (const row of pages.flatMap(page => page.rows)) {
    const columns = row.columns.split(' ').map(Number.parseFloat)
    row.items.forEach((item, index) => {
      const ratio = item.kind === 'note' ? 4 / 5 : item.width / item.height
      expect(columns[index] / row.height).toBeCloseTo(ratio)
    })
  }
})

it('keeps only visible pages, their neighbors, and a focused page mounted', () => {
  const uniform = Array.from({ length: 100 }, (_, index) => ({ left: index * 398, width: 390 }))
  expect(galleryPageWindow(uniform, 390, 0, null)).toEqual([0, 1])
  expect(galleryPageWindow(uniform, 390, 398 * 50 + 195, 3)).toEqual([3, 49, 50, 51, 52])
  expect(galleryPageWindow(uniform, 390, 398 * 99, null)).toEqual([98, 99])
  expect(galleryPageWindow([], 390, 0, null)).toEqual([])
})

it('mounts pages of different widths by where they actually sit', () => {
  const spans = [{ left: 0, width: 900 }, { left: 908, width: 300 }, { left: 1216, width: 500 }, { left: 1724, width: 400 }]
  expect(galleryPageWindow(spans, 400, 0, null)).toEqual([0, 1])
  expect(galleryPageWindow(spans, 400, 1000, null)).toEqual([0, 1, 2, 3])
  expect(galleryPageWindow(spans, 400, 2000, null)).toEqual([2, 3])
})
