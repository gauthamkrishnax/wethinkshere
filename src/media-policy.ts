import { isPhotoMime, VIDEO_LIMIT } from '../shared/media'

export const VIDEO_MAX_EDGE = 1280
export const VIDEO_BITRATE = 2_500_000
export const VIDEO_LEAD_IN_MS = 500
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
  if (!evenWidth || !evenHeight) throw new Error('This video is too tiny to make a smaller copy. You can still add the original.')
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
}

export function verifyVideoEncoding(
  actual: VideoMetadata & { audioTracks: number },
  expected: VideoMetadata & { leadIn?: number },
): void {
  const durationDrift = actual.duration - expected.duration
  const tolerance = Math.max(0.1, expected.duration * 0.005)
  const hasDuration = Number.isFinite(actual.duration) && actual.duration > 0
  // The recorder may hold the first frame while it wakes up and pad the end a little.
  // Never accept a copy that cuts off part of the original.
  const maxPadding = Math.max(0, expected.leadIn ?? 0) + Math.max(0.2, tolerance)
  if (!hasDuration || durationDrift < -tolerance || durationDrift > maxPadding) {
    throw new Error('This little video got changed while we were getting it ready. You can still add the original.')
  }
  if (actual.width !== expected.width || actual.height !== expected.height) {
    throw new Error('Your video came out a little differently than expected. You can still add the original.')
  }
  if (actual.audioTracks < 1) {
    throw new Error('We couldn’t keep your video’s sound safe. You can still add the original.')
  }
}
