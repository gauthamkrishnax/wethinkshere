import { describe, expect, it } from 'vitest'
import { fitWithin, selectPhotoVersion, verifyVideoEncoding } from '../src/media-policy'

describe('photo preparation policy', () => {
  it.each([
    [6000, 4000, 2560, { width: 2560, height: 1707 }],
    [4000, 6000, 2560, { width: 1707, height: 2560 }],
    [200, 100, 2560, { width: 200, height: 100 }],
    [6000, 4000, 480, { width: 480, height: 320 }],
  ])('fits %sx%s inside %s without upscaling', (width, height, limit, expected) => {
    expect(fitWithin(width, height, limit)).toEqual(expected)
  })

  describe('encoded video validation', () => {
    const expected = { width: 640, height: 360, duration: 5 }
    it('accepts a playable encoding with matching dimensions, duration, and audio', () => {
      expect(() => verifyVideoEncoding({ ...expected, audioTracks: 1 }, expected)).not.toThrow()
    })
    it('allows short recorder tail padding without accepting a shortened clip', () => {
      expect(() => verifyVideoEncoding({ ...expected, duration: 5.12, audioTracks: 1 }, expected)).not.toThrow()
      expect(() => verifyVideoEncoding({ ...expected, duration: 4.88, audioTracks: 1 }, expected)).toThrow(/timeline/)
      expect(() => verifyVideoEncoding({ ...expected, duration: 5.25, audioTracks: 1 }, expected)).toThrow(/timeline/)
    })
    it.each([
      { width: 640, height: 360, duration: Infinity, audioTracks: 1 },
      { width: 640, height: 360, duration: 2, audioTracks: 1 },
      { width: 360, height: 640, duration: 5, audioTracks: 1 },
      { width: 640, height: 360, duration: 5, audioTracks: 0 },
    ])('refuses incomplete or lossy timeline/audio metadata: %j', actual => {
      expect(() => verifyVideoEncoding(actual, expected)).toThrow(/audio|timeline|dimensions/)
    })
  })

  it('rejects invalid decoded dimensions instead of allocating a canvas', () => {
    expect(() => fitWithin(0, 100, 2560)).toThrow()
    expect(() => fitWithin(100, Infinity, 2560)).toThrow()
  })

  it('keeps a smaller supported original only when it already fits the photo bounds', () => {
    expect(selectPhotoVersion(100, 200, 1200, 800, 'image/jpeg')).toBe('original')
    expect(selectPhotoVersion(100, 200, 6000, 4000, 'image/jpeg')).toBe('encoded')
    expect(selectPhotoVersion(200, 100, 1200, 800, 'image/png')).toBe('encoded')
    expect(selectPhotoVersion(100, 200, 1200, 800, 'image/heic')).toBe('encoded')
  })
})
