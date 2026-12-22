import { isPhotoMime, VIDEO_LIMIT } from '../shared/media'

export const VIDEO_MAX_EDGE = 1280
export const VIDEO_BITRATE = 2_500_000
export const AUDIO_BITRATE = 128_000

const videoMimePreference = [
  'video/mp4;codecs=avc1.42E01F,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp8,opus',
  'video/webm',
]

export function selectVideoMime(isTypeSupported: (mime: string) => boolean): string | null {
  return videoMimePreference.find(isTypeSupported) ?? null
}

export function shouldCompressVideo(size: number, width: number, height: number, duration: number): boolean {
  return size > VIDEO_LIMIT || Math.max(width, height) > VIDEO_MAX_EDGE ||
    size * 8 / duration > VIDEO_BITRATE + AUDIO_BITRATE + 72_000
}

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
  const durationDrift = actual.duration - expected.duration
  const tolerance = Math.max(0.1, expected.duration * 0.005)
  // MediaRecorder can pad the end slightly; do not allow extra truncation.
  if (!Number.isFinite(actual.duration) || actual.duration <= 0 ||
      durationDrift < -tolerance || durationDrift > Math.max(0.2, tolerance) ||
      actual.width !== expected.width || actual.height !== expected.height || actual.audioTracks < 1) {
    throw new Error('The encoded video lost audio, changed dimensions, or has an invalid timeline.')
  }
}
