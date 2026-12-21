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

it('fills rows in catalogue order and moves the next complete row to a new page', () => {
  const items = [
    photo('landscape', 1200, 900), photo('portrait', 900, 1200),
    photo('wide', 1920, 1080), photo('square', 1000, 1000),
    photo('last', 900, 1200),
  ]
  const pages = galleryPages(items, { width: 390, height: 430, gap: 2 })

  expect(pages?.length).toBeGreaterThan(1)
  expect(pages?.flat(2).flatMap(row => row.items)).toEqual(items)
  for (const page of pages ?? []) {
    expect(page.reduce((height, row) => height + row.height, 2 * (page.length - 1))).toBeLessThanOrEqual(430)
    expect(page.every(row => row.width <= 390)).toBe(true)
  }
})

it('scales an unusually tall photo to fit the page without cropping it', () => {
  const tall = photo('tall', 600, 2400)
  const pages = galleryPages([tall], { width: 390, height: 600, gap: 2 })

  const row = pages?.[0][0]
  expect(row?.items).toEqual([tall])
  expect(row?.height).toBe(600)
  expect(row?.width).toBeCloseTo(150)
})

it('keeps only visible pages, their neighbors, and a focused page mounted', () => {
  const size = { width: 390, height: 600, gap: 8 }
  expect(galleryPageWindow(100, size, 0, null)).toEqual([0, 1])
  expect(galleryPageWindow(100, size, 398 * 50 + 195, 3)).toEqual([3, 49, 50, 51, 52])
  expect(galleryPageWindow(100, size, 398 * 99, null)).toEqual([98, 99])
})
