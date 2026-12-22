import { describe, expect, it } from 'vitest'
import {
  fitWithin, selectPhotoVersion, selectVideoMime, shouldCompressVideo, verifyVideoEncoding, videoEncodingSize,
} from '../src/media-policy'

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
      expect(() => verifyVideoEncoding({ ...expected, duration: 4.88, audioTracks: 1 }, expected)).toThrow(/little video got changed/)
      expect(() => verifyVideoEncoding({ ...expected, duration: 5.25, audioTracks: 1 }, expected)).toThrow(/little video got changed/)
    })
    it('allows a measured recorder lead-in before playback without accepting truncation', () => {
      const withLeadIn = { ...expected, duration: 10, leadIn: 0.6 }
      expect(() => verifyVideoEncoding({ ...expected, duration: 10.65, audioTracks: 1 }, withLeadIn)).not.toThrow()
      expect(() => verifyVideoEncoding({ ...expected, duration: 10.9, audioTracks: 1 }, withLeadIn)).toThrow(/little video got changed/)
      expect(() => verifyVideoEncoding({ ...expected, duration: 9.75, audioTracks: 1 }, withLeadIn)).toThrow(/little video got changed/)
    })
    it('gently explains when the video has changed during preparation', () => {
      expect(() => verifyVideoEncoding({ ...expected, duration: 9.84, audioTracks: 1 }, { ...expected, duration: 10 }))
        .toThrow(/add the original/)
    })
    it('gently explains when the video duration cannot be checked', () => {
      expect(() => verifyVideoEncoding({ ...expected, duration: Infinity, audioTracks: 1 }, expected))
        .toThrow(/add the original/)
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

    it('prefers MP4 recording and falls back to WebM only when supported', () => {
      expect(selectVideoMime(type => type.startsWith('video/mp4'))).toMatch(/^video\/mp4/)
      expect(selectVideoMime(type => type === 'video/webm;codecs=vp8,opus')).toBe('video/webm;codecs=vp8,opus')
      expect(selectVideoMime(() => false)).toBeNull()
    })
  })
})
