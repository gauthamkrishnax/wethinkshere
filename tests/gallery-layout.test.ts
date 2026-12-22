import { expect, it, vi } from 'vitest'
import type { MediaItem, NoteItem } from '../shared/media'
import { galleryStacks, galleryTileWindow, newestStackIndices, shuffleMemories, windowAboveStacks } from '../src/gallery-layout'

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

it.each([380, 600, 900])('mixes two- and three-card stacks at %ipx without cropping or uneven gutters', height => {
  const note: NoteItem = { kind: 'note', id: 'note', text: 'Just us', createdAt: 1 }
  const items = [
    photo('landscape', 1200, 900), photo('another landscape', 800, 600),
    photo('wide', 2000, 1000), note, photo('square', 1000, 1000),
  ]
  const stacks = galleryStacks([items], { height, gap: 8 }).map(stack => stack.tiles)
  expect(stacks.map(stack => stack.length)).toEqual([2, 3])
  expect(stacks.flat().map(tile => tile.item)).toEqual(items)
  const [[first], [wide, card, square]] = stacks
  expect(first.left).toBe(0)
  expect(wide.left - first.width).toBeCloseTo(8)
  expect(wide.height).toBeLessThan(card.height)
  expect(card.height).toBeLessThan(square.height)

  for (const stack of stacks) {
    let bottom = 0
    for (const tile of stack) {
      expect(tile.top).toBeCloseTo(bottom)
      expect(tile.left).toBe(stack[0].left)
      expect(tile.width).toBe(stack[0].width)
      expect(tile.height).toBeLessThanOrEqual(height / 2)
      if (tile.item.kind !== 'note') expect(tile.width / tile.height).toBeCloseTo(tile.item.width / tile.item.height)
      bottom = tile.top + tile.height + 8
    }
    expect(bottom - 8).toBeCloseTo(height)
  }
})

it('appends new stacks without moving previously displayed tiles', () => {
  const first = [photo('wide', 2400, 900), photo('tall', 450, 900)]
  const next = [photo('more', 1200, 900), photo('another', 1000, 800), photo('last', 900, 1200)]
  const size = { height: 600, gap: 8 }
  const before = galleryStacks([first], size)
  const after = galleryStacks([first, next], size)

  expect(after.slice(0, before.length)).toEqual(before)
  expect(after[1].tiles.map(tile => tile.item)).toEqual(next)
  expect(after[1].left).toBeCloseTo(before[0].width + 8)
})

it('leaves room for an empty second row when there is only one item', () => {
  const tall = photo('tall', 600, 2400)
  const note: NoteItem = { kind: 'note', id: 'alone', text: 'Just us', createdAt: 1 }

  for (const [item, ratio] of [[tall, 1 / 4], [note, 4 / 5]] as const) {
    const stacks = galleryStacks([[item]], { height: 600, gap: 8 }).map(stack => stack.tiles)
    expect(stacks.map(stack => stack.map(tile => tile.item))).toEqual([[item]])
    expect(stacks[0][0].height).toBe(296)
    expect(stacks[0][0].width).toBeCloseTo(296 * ratio)
  }
})

it('leaves unavoidable space below an extreme stack rather than breaking the gutter or height cap', () => {
  const note: NoteItem = { kind: 'note', id: 'note-1', text: 'Our rainy walk', createdAt: 1 }
  const tall = photo('tall', 300, 1200)
  const [{ tiles: [picture, card] }] = galleryStacks([[tall, note]], { height: 600, gap: 8 })

  expect(picture.height).toBe(296)
  expect(picture.width / picture.height).toBeCloseTo(1 / 4)
  expect(card.top - picture.height).toBeCloseTo(8)
  expect(card.width).toBeCloseTo(picture.width)
  expect(card.top + card.height).toBeLessThan(600)
  expect(card.width / card.height).toBeGreaterThan(1 / 2)
  expect(card.width / card.height).toBeLessThan(4 / 5)
})

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => from + index)

it('mounts every tile until the wall is very large', () => {
  const spans = Array.from({ length: windowAboveStacks }, (_, index) => ({ left: index * 398, width: 390 }))
  expect(galleryTileWindow(spans, 390, 398 * 100, new Set())).toEqual(range(0, windowAboveStacks))
  expect(galleryTileWindow([], 390, 0, new Set())).toEqual([])
})

it('on very large walls keeps three screens around the view plus the stacks it is told to keep', () => {
  const spans = Array.from({ length: 400 }, (_, index) => ({ left: index * 398, width: 390 }))
  // Three 390px screens either side of 398 * 200 reach from stack 197 to stack 203.
  expect(galleryTileWindow(spans, 390, 398 * 200, new Set([100, 350, 5]))).toEqual([5, 100, ...range(197, 204), 350])
  expect(galleryTileWindow(spans, 390, 0, new Set())).toEqual(range(0, 4))
  expect(galleryTileWindow(spans, 390, 398 * 399, new Set())).toEqual(range(396, 400))
})

it('mounts tiles of different widths by where they actually sit on very large walls', () => {
  const spans = [
    ...Array.from({ length: windowAboveStacks }, (_, index) => ({ left: index * 100, width: 92 })),
    { left: windowAboveStacks * 100, width: 2000 },
  ]
  const last = spans.length - 1
  expect(galleryTileWindow(spans, 100, spans[last].left - 200, new Set())).toEqual([...range(145, 150), last])
  expect(galleryTileWindow(spans, 100, spans[last].left + 1500, new Set())).toEqual([last])
})

it('finds the stacks holding the newest memories wherever shuffling placed them', () => {
  const at = (id: string, createdAt: number) => ({ tiles: [{ item: { ...photo(id, 4, 3), createdAt } }] })
  const stacks = [at('old', 1), at('newest', 50), at('older', 2), { tiles: [at('a', 3).tiles[0], at('b', 40).tiles[0]] }]
  expect([...newestStackIndices(stacks, 2)].sort()).toEqual([1, 3])
  expect(newestStackIndices(stacks, 0).size).toBe(0)
})

it('places a lead tile under the first memory without dropping or reordering memories', () => {
  const items = [photo('one', 1200, 900), photo('two', 1200, 900), photo('three', 900, 1200)]
  const stacks = galleryStacks([items], { height: 600, gap: 8 }, 1.2)
  const [first] = stacks
  expect(first.tiles.map(tile => tile.item)).toEqual([items[0]])
  expect(first.lead).toEqual({ left: 0, top: first.tiles[0].height + 8, width: first.width, height: first.width / 1.2 })
  expect(first.lead!.top + first.lead!.height).toBeLessThanOrEqual(600)
  expect(stacks.slice(1).every(stack => !stack.lead)).toBe(true)
  expect(stacks.flatMap(stack => stack.tiles.map(tile => tile.item))).toEqual(items)
})

it('gives the lead tile its own stack when there are no memories yet', () => {
  expect(galleryStacks([], { height: 600, gap: 8 }, 1.2)).toEqual([
    { left: 0, width: 592 / 2 * 1.2, tiles: [], lead: { left: 0, top: 0, width: 592 / 2 * 1.2, height: 592 / 2 } },
  ])
})
