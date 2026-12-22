import { expect, it } from 'vitest'
import { pickNextClip } from '../src/little-us-random'

it('randomly selects a different clip after the previous one finishes', () => {
  const clips = ['kiss', 'talk', 'laugh']

  expect(pickNextClip(clips, 'talk', () => 0)).toBe('kiss')
  expect(pickNextClip(clips, 'talk', () => 0.999)).toBe('laugh')
})

it('keeps looping when only one clip is available', () => {
  expect(pickNextClip(['kiss'], 'kiss', () => 0)).toBe('kiss')
})

it('does not select a clip from an empty list', () => {
  expect(pickNextClip([], null, () => 0)).toBeUndefined()
})
