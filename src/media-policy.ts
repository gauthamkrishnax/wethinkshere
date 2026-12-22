import { isPhotoMime, VIDEO_LIMIT } from '../shared/media'

export const VIDEO_MAX_EDGE = 1280
export const VIDEO_BITRATE = 2_500_000
export const AUDIO_BITRATE = 128_000

export function shouldCompressVideo(size: number, width: number, height: number, duration: number): boolean {
  return size > VIDEO_LIMIT || Math.max(width, height) > VIDEO_MAX_EDGE ||
    size * 8 / duration > VIDEO_BITRATE + AUDIO_BITRATE + 72_000
}

export function fitWithin(width: number, height: number, limit: number) {
  if (![width, height, limit].every(value => Number.isFinite(value) && value > 0)) {
    throw new Error('This memory came through a little blurry. Try choosing it again.')
  }
  const scale = Math.min(1, limit / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

export function videoEncodingSize(width: number, height: number) {
  const fitted = fitWithin(width, height, VIDEO_MAX_EDGE)
  // H.264 encoders can round odd dimensions down.
  const evenWidth = fitted.width - fitted.width % 2
  const evenHeight = fitted.height - fitted.height % 2
  if (!evenWidth || !evenHeight) throw new Error('This video is too tiny to make a smaller copy.')
  return { width: evenWidth, height: evenHeight }
}

export function selectPhotoVersion(
  originalSize: number, encodedSize: number, width: number, height: number, mime: string,
): 'original' | 'encoded' {
  return isPhotoMime(mime) && Math.max(width, height) <= 2560 && originalSize <= encodedSize ? 'original' : 'encoded'
}

interface VideoMetadata {
  width: number
  height: number
  duration: number
  audioTracks: number
}

export function verifyVideoEncoding(actual: VideoMetadata, expected: VideoMetadata): void {
  const durationDrift = actual.duration - expected.duration
  const tolerance = Math.max(0.1, expected.duration * 0.005)
  const hasDuration = Number.isFinite(actual.duration) && actual.duration > 0
  if (!hasDuration || durationDrift < -tolerance || durationDrift > Math.max(0.2, tolerance)) {
    throw new Error('This little video got changed while we were getting it ready.')
  }
  if (actual.width !== expected.width || actual.height !== expected.height) {
    throw new Error('Your video came out a little differently than expected.')
  }
  if (actual.audioTracks !== expected.audioTracks) {
    throw new Error('We couldn’t keep your video’s sound safe.')
  }
}
