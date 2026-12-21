import { isPhotoMime } from '../shared/media'

export function fitWithin(width: number, height: number, limit: number) {
  if (![width, height, limit].every(value => Number.isFinite(value) && value > 0)) {
    throw new Error('The media has invalid dimensions.')
  }
  const scale = Math.min(1, limit / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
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
}

export function verifyVideoEncoding(actual: VideoMetadata & { audioTracks: number }, expected: VideoMetadata): void {
  if (!Number.isFinite(actual.duration) || actual.duration <= 0 ||
      Math.abs(actual.duration - expected.duration) > Math.max(0.1, expected.duration * 0.005) ||
      actual.width !== expected.width || actual.height !== expected.height || actual.audioTracks < 1) {
    throw new Error('The encoded video lost audio, changed dimensions, or has an invalid timeline.')
  }
}
