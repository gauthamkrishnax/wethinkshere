import { isPhotoMime, isVideoMime, PHOTO_LIMIT, VIDEO_LIMIT, PREVIEW_LIMIT, type MediaKind, type MediaMime } from '../shared/media'
import {
  AUDIO_BITRATE, fitWithin, selectPhotoVersion, selectVideoMime, shouldCompressVideo,
  VIDEO_BITRATE, VIDEO_MAX_EDGE, verifyVideoEncoding,
} from './media-policy'

export interface VideoCompressionProgress {
  canvas: HTMLCanvasElement
  currentTime: number
  duration: number
}

export interface PreparedMedia {
  blob: Blob
  preview: Blob
  filename: string
  kind: MediaKind
  mime: MediaMime
  width: number
  height: number
  duration: number | null
  notice?: string
  requiresConsent: boolean
}

function canvasFor(width: number, height: number, limit: number) {
  const canvas = document.createElement('canvas')
  Object.assign(canvas, fitWithin(width, height, limit))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This browser cannot prepare images. Try an up-to-date browser.')
  return { canvas, context }
}

async function encode(canvas: HTMLCanvasElement, limit: number): Promise<Blob> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(value => value ? resolve(value) : reject(new Error('The browser could not encode this image.')), 'image/webp', 0.85)
  })
  if (!isPhotoMime(blob.type)) throw new Error('This browser did not produce a supported image format.')
  if (blob.size === 0 || blob.size > limit) throw new Error('The prepared image is empty or too large. Choose another source image.')
  return blob
}

function extension(mime: string) {
  return mime === 'image/jpeg' ? 'jpg' : mime.split('/')[1]
}

function outputName(name: string, mime: string) {
  return `${name.replace(/\.[^.]+$/, '').slice(0, 170) || 'memory'}.${extension(mime)}`
}

async function preparePhoto(file: File, signal: AbortSignal): Promise<PreparedMedia> {
  if (file.size > 100_000_000) throw new Error('This source photo is too large to safely prepare on a phone. Choose one under 100 MB.')
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch (error) {
    if (signal.aborted) throw signal.reason
    throw new Error('This photo cannot be decoded here. Convert HEIC/HEIF or other unsupported formats to JPEG, PNG, or WebP.', { cause: error })
  }
  try {
    signal.throwIfAborted()
    if (bitmap.width * bitmap.height > 60_000_000) throw new Error('This photo exceeds 60 megapixels. Resize it before uploading.')
    const thumb = canvasFor(bitmap.width, bitmap.height, 480)
    thumb.context.drawImage(bitmap, 0, 0, thumb.canvas.width, thumb.canvas.height)
    const preview = await encode(thumb.canvas, PREVIEW_LIMIT)
    const full = canvasFor(bitmap.width, bitmap.height, 2560)
    full.context.drawImage(bitmap, 0, 0, full.canvas.width, full.canvas.height)
    let optimized: Blob
    try {
      optimized = await encode(full.canvas, PHOTO_LIMIT)
    } catch (error) {
      signal.throwIfAborted()
      if (!isPhotoMime(file.type) || file.size > PHOTO_LIMIT) throw error
      return {
        blob: file, preview, filename: file.name.slice(0, 200), kind: 'photo', mime: file.type,
        width: bitmap.width, height: bitmap.height, duration: null,
        notice: "We couldn't make a smaller copy. You can still add the original.",
        requiresConsent: true,
      }
    }
    signal.throwIfAborted()
    const original = selectPhotoVersion(file.size, optimized.size, bitmap.width, bitmap.height, file.type) === 'original'
    const blob = original ? file : optimized
    if (!isPhotoMime(blob.type)) throw new Error('The selected photo format is not supported.')
    return {
      blob, preview, filename: original ? file.name.slice(0, 200) : outputName(file.name, blob.type),
      kind: 'photo', mime: blob.type, width: original ? bitmap.width : full.canvas.width,
      height: original ? bitmap.height : full.canvas.height, duration: null,
      requiresConsent: original,
    }
  } finally {
    bitmap.close()
  }
}

function videoEvent(video: HTMLVideoElement, name: string, signal: AbortSignal, timeout = 20_000): Promise<void> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const finish = (error?: Error | DOMException) => {
      clearTimeout(timer)
      video.removeEventListener(name, loaded)
      video.removeEventListener('error', failed)
      signal.removeEventListener('abort', aborted)
      if (error) reject(error)
      else resolve()
    }
    const loaded = () => finish()
    const failed = () => finish(new Error('This video cannot be played here. Convert it to browser-compatible MP4 (H.264/AAC) or WebM.'))
    const aborted = () => finish(new DOMException('Preparation cancelled.', 'AbortError'))
    const timer = setTimeout(() => finish(new Error('Loading the video took too long. Try a smaller, browser-compatible clip.')), timeout)
    video.addEventListener(name, loaded, { once: true })
    video.addEventListener('error', failed, { once: true })
    signal.addEventListener('abort', aborted, { once: true })
  })
}

function hasCapture(video: HTMLVideoElement): video is HTMLVideoElement & { captureStream(): MediaStream } {
  return 'captureStream' in video && typeof video.captureStream === 'function'
}

async function verifyEncodedVideo(
  blob: Blob, expected: { width: number; height: number; duration: number }, signal: AbortSignal,
): Promise<void> {
  const url = URL.createObjectURL(blob)
  const probe = document.createElement('video')
  probe.muted = true
  probe.preload = 'auto'
  let captured: MediaStream | undefined
  try {
    const loaded = videoEvent(probe, 'loadeddata', signal)
    probe.src = url
    probe.load()
    await loaded
    const seek = videoEvent(probe, 'seeked', signal)
    probe.currentTime = expected.duration / 2
    await seek
    captured = hasCapture(probe) ? probe.captureStream() : undefined
    verifyVideoEncoding({
      width: probe.videoWidth, height: probe.videoHeight, duration: probe.duration,
      audioTracks: captured?.getAudioTracks().length ?? 0,
    }, expected)
  } catch (error) {
    signal.throwIfAborted()
    throw new Error('The browser could not verify playback, audio, or seeking of the compressed video.', { cause: error })
  } finally {
    captured?.getTracks().forEach(track => track.stop())
    probe.removeAttribute('src')
    probe.load()
    URL.revokeObjectURL(url)
  }
}

async function compressVideo(
  video: HTMLVideoElement,
  signal: AbortSignal,
  onProgress?: (progress: VideoCompressionProgress) => void,
): Promise<{ blob: Blob; width: number; height: number }> {
  signal.throwIfAborted()
  const mime = typeof MediaRecorder === 'undefined'
    ? null
    : selectVideoMime(type => MediaRecorder.isTypeSupported(type))
  if (!hasCapture(video) || !mime) {
    throw new Error('Video compression is not supported by this browser.')
  }
  if (video.duration > 120) throw new Error('In-browser compression is limited to two-minute clips to avoid lengthy phone processing.')
  if (video.currentTime !== 0) {
    const seek = videoEvent(video, 'seeked', signal)
    video.currentTime = 0
    await seek
  }
  const source = video.captureStream()
  const { canvas, context } = canvasFor(video.videoWidth, video.videoHeight, VIDEO_MAX_EDGE)
  if (typeof canvas.captureStream !== 'function') {
    source.getTracks().forEach(track => track.stop())
    throw new Error('This browser cannot capture resized video.')
  }
  const audio = source.getAudioTracks()
  if (!audio.length) {
    source.getTracks().forEach(track => track.stop())
    throw new Error('Audio preservation could not be confirmed, so this clip will not be re-encoded.')
  }
  const stream = canvas.captureStream(30)
  audio.forEach(track => stream.addTrack(track))
  let frame = 0
  try {
    const recorder = new MediaRecorder(stream, {
      mimeType: mime, videoBitsPerSecond: VIDEO_BITRATE, audioBitsPerSecond: AUDIO_BITRATE,
    })
    const chunks: Blob[] = []
    let size = 0
    const blob = await new Promise<Blob>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer)
        video.removeEventListener('playing', start)
        video.removeEventListener('ended', ended)
        video.removeEventListener('error', failed)
        signal.removeEventListener('abort', aborted)
        video.pause()
        if (error) reject(error)
        if (recorder.state !== 'inactive') recorder.stop()
      }
      const ended = () => finish()
      const failed = () => finish(new Error('Video compression failed.'))
      const aborted = () => finish(new DOMException('Preparation cancelled.', 'AbortError'))
      const timer = setTimeout(() => finish(new Error('Video compression timed out.')), (video.duration + 30) * 1000)
      recorder.ondataavailable = event => {
        size += event.data.size
        if (size > VIDEO_LIMIT) { finish(new Error('The optimized video exceeds 80 MB.')); return }
        if (event.data.size) chunks.push(event.data)
      }
      recorder.onerror = failed
      recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType.split(';')[0] }))
      const start = () => {
        try {
          draw()
          recorder.start()
        } catch (error) {
          finish(new Error('The browser could not start video compression.', { cause: error }))
        }
      }
      const progress = () => onProgress?.({ canvas, currentTime: video.currentTime, duration: video.duration })
      video.addEventListener('playing', start, { once: true })
      video.addEventListener('ended', ended, { once: true })
      video.addEventListener('error', failed, { once: true })
      signal.addEventListener('abort', aborted, { once: true })
      video.play().catch(error => finish(new Error('The browser could not start video compression.', { cause: error })))
      const draw = () => {
        try {
          context.drawImage(video, 0, 0, canvas.width, canvas.height)
          progress()
          frame = requestAnimationFrame(draw)
        } catch (error) {
          finish(new Error('The browser could not prepare a video frame.', { cause: error }))
        }
      }
    })
    signal.throwIfAborted()
    if (blob.size === 0) throw new Error('The browser produced an empty video.')
    await verifyEncodedVideo(blob, { width: canvas.width, height: canvas.height, duration: video.duration }, signal)
    return { blob, width: canvas.width, height: canvas.height }
  } finally {
    cancelAnimationFrame(frame)
    stream.getTracks().forEach(track => track.stop())
    source.getTracks().forEach(track => track.stop())
    video.pause()
  }
}

async function prepareVideo(
  file: File,
  signal: AbortSignal,
  onProgress?: (progress: VideoCompressionProgress) => void,
): Promise<PreparedMedia> {
  if (!isVideoMime(file.type)) throw new Error('Choose MP4 or WebM. MOV/HEVC clips may need conversion to H.264/AAC MP4 first.')
  if (file.size > 250_000_000) throw new Error('Choose a short source video under 250 MB for browser preparation.')
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  try {
    const loaded = videoEvent(video, 'loadeddata', signal)
    video.src = url
    video.load()
    await loaded
    if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error('The video has no valid duration.')
    const thumb = canvasFor(video.videoWidth, video.videoHeight, 480)
    thumb.context.drawImage(video, 0, 0, thumb.canvas.width, thumb.canvas.height)
    const preview = await encode(thumb.canvas, PREVIEW_LIMIT)
    let result: { blob: Blob; width: number; height: number } | undefined
    let reason = ''
    if (shouldCompressVideo(file.size, video.videoWidth, video.videoHeight, video.duration)) {
      try {
        result = await compressVideo(video, signal, onProgress)
        if (result.blob.size >= file.size) {
          result = undefined
          reason = 'Compression did not reduce the file size.'
        }
      } catch (error) {
        signal.throwIfAborted()
        reason = error instanceof Error ? error.message : 'Video compression failed.'
      }
    }
    signal.throwIfAborted()
    if (!result && file.size > VIDEO_LIMIT) {
      throw new Error(`${reason ? `${reason} ` : ''}The original exceeds 80 MB. Convert or trim it before uploading.`)
    }
    const blob = result?.blob ?? file
    if (!isVideoMime(blob.type)) throw new Error('The selected video format is not supported.')
    return {
      blob, preview, filename: result ? outputName(file.name, blob.type) : file.name.slice(0, 200),
      kind: 'video', mime: blob.type, width: result?.width ?? video.videoWidth,
      height: result?.height ?? video.videoHeight, duration: video.duration,
      requiresConsent: !result,
      notice: result
        ? 'A smaller copy is ready. Check that it looks and sounds right.'
        : reason
          ? `${reason} You can still add the original after checking it.`
          : 'This clip already fits the compression target. Add the original after checking it.',
    }
  } finally {
    video.pause()
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

export async function prepareMedia(
  file: File,
  signal: AbortSignal,
  onProgress?: (progress: VideoCompressionProgress) => void,
): Promise<PreparedMedia> {
  signal.throwIfAborted()
  if (!file.size) throw new Error('Choose a non-empty file.')
  if (file.type.startsWith('video/')) return prepareVideo(file, signal, onProgress)
  if (['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/avif'].includes(file.type)) {
    return preparePhoto(file, signal)
  }
  throw new Error('Unsupported file. Choose a still photo (JPEG, PNG, WebP, HEIC/HEIF, AVIF) or an MP4/WebM video. HEIC/HEIF decoding depends on your browser.')
}
