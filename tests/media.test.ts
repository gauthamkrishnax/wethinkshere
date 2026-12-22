import { describe, expect, it } from 'vitest'
import {
  fitWithin, selectPhotoVersion, shouldCompressVideo, verifyVideoEncoding, videoEncodingSize,
} from '../src/media-policy'
import { countNoteCharacters, wallItemKey } from '../shared/media'

describe('photo preparation policy', () => {
  it('counts note characters by Unicode code point', () => {
    expect(countNoteCharacters('💌'.repeat(280))).toBe(280)
    expect(countNoteCharacters('💌'.repeat(281))).toBe(281)
  })

  it('keeps wall identity distinct when different item kinds share an ID', () => {
    expect(wallItemKey({ kind: 'note', id: 'same-id' }))
      .not.toBe(wallItemKey({ kind: 'photo', id: 'same-id' }))
  })

  it.each([
    [6000, 4000, 2560, { width: 2560, height: 1707 }],
    [4000, 6000, 2560, { width: 1707, height: 2560 }],
    [200, 100, 2560, { width: 200, height: 100 }],
    [6000, 4000, 480, { width: 480, height: 320 }],
  ])('fits %sx%s inside %s without upscaling', (width, height, limit, expected) => {
    expect(fitWithin(width, height, limit)).toEqual(expected)
  })

  describe('encoded video validation', () => {
    const expected = { width: 640, height: 360, duration: 5, audioTracks: 1 }
    it('accepts a playable encoding with matching dimensions, duration, and audio', () => {
      expect(() => verifyVideoEncoding({ ...expected, audioTracks: 1 }, expected)).not.toThrow()
    })
    it('allows minor end padding without accepting a shortened clip', () => {
      expect(() => verifyVideoEncoding({ ...expected, duration: 5.12, audioTracks: 1 }, expected)).not.toThrow()
      expect(() => verifyVideoEncoding({ ...expected, duration: 4.88, audioTracks: 1 }, expected)).toThrow(/little video got changed/)
      expect(() => verifyVideoEncoding({ ...expected, duration: 5.25, audioTracks: 1 }, expected)).toThrow(/little video got changed/)
    })
    it('can make a smaller copy of a video that never had sound', () => {
      const silent = { ...expected, audioTracks: 0 }
      expect(() => verifyVideoEncoding(silent, silent)).not.toThrow()
    })
    it('rejects a copy that loses one of the original audio tracks', () => {
      expect(() => verifyVideoEncoding({ ...expected, audioTracks: 1 }, { ...expected, audioTracks: 2 }))
        .toThrow(/sound/)
    })
    it.each([
      { width: 640, height: 360, duration: Infinity, audioTracks: 1 },
      { width: 640, height: 360, duration: 2, audioTracks: 1 },
      { width: 360, height: 640, duration: 5, audioTracks: 1 },
      { width: 640, height: 360, duration: 5, audioTracks: 0 },
    ])('gives a helpful message when the video is not ready to share: %j', actual => {
      expect(() => verifyVideoEncoding(actual, expected)).toThrow(/safe|got changed|differently than expected/)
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

  describe('video preparation policy', () => {
    it.each([
      [1920, 1088, { width: 1280, height: 724 }],
      [1088, 1920, { width: 724, height: 1280 }],
      [641, 361, { width: 640, height: 360 }],
    ])('gives the video encoder even dimensions without upscaling %sx%s', (width, height, expected) => {
      expect(videoEncodingSize(width, height)).toEqual(expected)
    })

    it('compresses videos above 720p or above the target bitrate', () => {
      expect(shouldCompressVideo(20_000_000, 1920, 1080, 60)).toBe(true)
      expect(shouldCompressVideo(25_000_000, 1280, 720, 60)).toBe(true)
      expect(shouldCompressVideo(81_000_000, 1280, 720, 300)).toBe(true)
    })

    it('skips compression when a video already fits the resolution and bitrate targets', () => {
      expect(shouldCompressVideo(18_000_000, 1280, 720, 60)).toBe(false)
      expect(shouldCompressVideo(5_000_000, 720, 1280, 30)).toBe(false)
    })

  })
})
