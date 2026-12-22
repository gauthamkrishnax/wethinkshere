import { expect, it, vi } from 'vitest'
import type { MediaItem } from '../shared/media'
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
    photo('last', 900, 1200),
  ]
  const pages = galleryPages(items, { width: 390, height: 430, gap: 2 })

  expect(pages?.length).toBeGreaterThan(1)
  expect(pages?.flatMap(page => page.rows).flatMap(row => row.items)).toEqual(items)
})

it('stretches every page to the full gallery height without cropping photos', () => {
  const shapes = [[1600, 1200], [1200, 1600], [1920, 1080], [1000, 1000], [900, 1600], [2000, 900]]
  const items = Array.from({ length: 30 }, (_, index) => photo(`p${index}`, ...shapes[index % shapes.length] as [number, number]))
  const gap = 8
  const pages = galleryPages(items, { width: 412, height: 700, gap }) ?? []

  expect(pages.length).toBeGreaterThan(1)
  for (const page of pages) {
    expect(pageHeight(page, gap)).toBeCloseTo(700)
    expect(page.width).toBeCloseTo(Math.max(...page.rows.map(row => row.width)))
    for (const row of page.rows) {
      const columns = row.columns.split(' ').map(column => Number.parseFloat(column))
      expect(columns.reduce((sum, width) => sum + width, gap * (columns.length - 1))).toBeCloseTo(row.width)
      row.items.forEach((item, index) => expect(columns[index] / row.height).toBeCloseTo(item.width / item.height))
    }
  }
})

it('scales an unusually tall photo to fit the page without cropping it', () => {
  const tall = photo('tall', 600, 2400)
  const pages = galleryPages([tall], { width: 390, height: 600, gap: 2 })

  const row = pages?.[0].rows[0]
  expect(row?.items).toEqual([tall])
  expect(row?.height).toBe(600)
  expect(row?.width).toBeCloseTo(150)
  expect(pages?.[0].width).toBeCloseTo(150)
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
