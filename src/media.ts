import { isPhotoMime, isVideoMime, PHOTO_LIMIT, VIDEO_LIMIT, PREVIEW_LIMIT, type MediaKind, type MediaMime } from '../shared/media'
import {
  AUDIO_BITRATE, fitWithin, selectPhotoVersion, shouldCompressVideo,
  VIDEO_BITRATE, verifyVideoEncoding, videoEncodingSize,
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

function canvasFor(size: { width: number; height: number }) {
  const canvas = document.createElement('canvas')
  Object.assign(canvas, size)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This browser is having a little trouble with your photo. Try opening it in a newer browser.')
  return { canvas, context }
}

async function encode(canvas: HTMLCanvasElement, limit: number): Promise<Blob> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(value => value ? resolve(value) : reject(new Error('Your photo wouldn’t get ready this time. Try another one.')), 'image/webp', 0.85)
  })
  if (!isPhotoMime(blob.type)) throw new Error('This photo came out in a format we can’t use. Try another one.')
  if (blob.size === 0 || blob.size > limit) throw new Error('This photo is a little too much for us to tuck in. Try a smaller one.')
  return blob
}

function extension(mime: string) {
  return mime === 'image/jpeg' ? 'jpg' : mime.split('/')[1]
}

function outputName(name: string, mime: string) {
  return `${name.replace(/\.[^.]+$/, '').slice(0, 170) || 'memory'}.${extension(mime)}`
}

async function preparePhoto(file: File, signal: AbortSignal): Promise<PreparedMedia> {
  if (file.size > 100_000_000) throw new Error('This photo is too big to get ready on your phone. Try one under 100 MB.')
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch (error) {
    if (signal.aborted) throw signal.reason
    throw new Error('This photo is a little tricky for your browser to open. Try a JPEG, PNG, or WebP copy.', { cause: error })
  }
  try {
    signal.throwIfAborted()
    if (bitmap.width * bitmap.height > 60_000_000) throw new Error('This photo is too big to get ready on your phone. Try a smaller copy.')
    const thumb = canvasFor(fitWithin(bitmap.width, bitmap.height, 480))
    thumb.context.drawImage(bitmap, 0, 0, thumb.canvas.width, thumb.canvas.height)
    const preview = await encode(thumb.canvas, PREVIEW_LIMIT)
    const full = canvasFor(fitWithin(bitmap.width, bitmap.height, 2560))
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
        notice: "We couldn't make a smaller copy this time. You can still add the original if you'd like.",
        requiresConsent: true,
      }
    }
    signal.throwIfAborted()
    const original = selectPhotoVersion(file.size, optimized.size, bitmap.width, bitmap.height, file.type) === 'original'
    const blob = original ? file : optimized
    if (!isPhotoMime(blob.type)) throw new Error('This photo came out in a format we can’t use. Try another one.')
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
    const failed = () => finish(new Error('Your video is a little tricky for this browser to open. Try an MP4 or WebM copy.'))
    const aborted = () => finish(new DOMException('Preparation cancelled.', 'AbortError'))
    const timer = setTimeout(() => finish(new Error('Your video is taking a while to open. Try a shorter clip.')), timeout)
    video.addEventListener(name, loaded, { once: true })
    video.addEventListener('error', failed, { once: true })
    signal.addEventListener('abort', aborted, { once: true })
  })
}

async function inspectEncodedVideo(blob: Blob, duration: number, signal: AbortSignal) {
  const url = URL.createObjectURL(blob)
  const probe = document.createElement('video')
  probe.muted = true
  probe.preload = 'auto'
  try {
    const loaded = videoEvent(probe, 'loadeddata', signal)
    probe.src = url
    probe.load()
    await loaded
    if (Number.isFinite(probe.duration) && probe.duration > 0) {
      const seek = videoEvent(probe, 'seeked', signal)
      probe.currentTime = Math.min(duration, probe.duration) / 2
      await seek
    }
    return { width: probe.videoWidth, height: probe.videoHeight, duration: probe.duration }
  } catch (error) {
    signal.throwIfAborted()
    throw new Error('We couldn’t check that your little video still plays right.', { cause: error })
  } finally {
    probe.removeAttribute('src')
    probe.load()
    URL.revokeObjectURL(url)
  }
}

async function compressVideo(
  file: File,
  video: HTMLVideoElement,
  signal: AbortSignal,
  onProgress?: (progress: VideoCompressionProgress) => void,
): Promise<{ blob: Blob; width: number; height: number }> {
  signal.throwIfAborted()
  const duration = video.duration
  if (duration > 120) throw new Error('This video is a bit long to get ready here. Try a clip under two minutes.')
  const { BlobSource, BufferTarget, Conversion, Input, MP4, Mp4OutputFormat, Output, Quality, WEBM, WebMOutputFormat } =
    await import('mediabunny')
  signal.throwIfAborted()
  const formats = [MP4, WEBM]
  const input = new Input({ source: new BlobSource(file), formats })
  try {
    const [mainVideo, audioTracks] = await Promise.all([input.getPrimaryVideoTrack(), input.getAudioTracks()])
    signal.throwIfAborted()
    if (!mainVideo) throw new Error('We couldn’t find the picture in this video. Try another clip.')
    const size = videoEncodingSize(video.videoWidth, video.videoHeight)
    const preview = onProgress ? canvasFor(size) : undefined
    let lastPreview = -Infinity
    const profiles = [
      { format: new Mp4OutputFormat({ fastStart: false }), mime: 'video/mp4', video: 'avc', audio: 'aac' },
      { format: new WebMOutputFormat(), mime: 'video/webm', video: 'vp8', audio: 'opus' },
    ] as const
    let failure: Error | undefined
    for (const profile of profiles) {
      const target = new BufferTarget()
      const output = new Output({ format: profile.format, target })
      const conversion = await Conversion.init({
        input, output, tags: {},
        video: track => track === mainVideo ? {
          ...size, fit: 'contain', allowTransformationMetadata: false, codec: profile.video,
          quality: new Quality({ bitrate: VIDEO_BITRATE }),
          process: preview ? sample => {
            const now = performance.now()
            if (now - lastPreview >= 125) {
              lastPreview = now
              sample.draw(preview.context, 0, 0, size.width, size.height)
              onProgress?.({ canvas: preview.canvas, currentTime: Math.min(duration, Math.max(0, sample.timestamp)), duration })
            }
            return sample
          } : undefined,
        } : { discard: true },
        audio: { codec: profile.audio, quality: new Quality({ bitrate: AUDIO_BITRATE }) },
      })
      if (!conversion.isValid || !conversion.utilizedTracks.includes(mainVideo) ||
          audioTracks.some(track => !conversion.utilizedTracks.includes(track))) {
        await conversion.cancel()
        continue
      }
      const timeout = AbortSignal.timeout((duration + 30) * 1000)
      const tooLarge = new AbortController()
      const stopWatching = target.on('write', ({ end }) => {
        if (end > VIDEO_LIMIT) tooLarge.abort()
      })
      try {
        await conversion.execute({ pauseSignal: AbortSignal.any([signal, tooLarge.signal, timeout]) })
      } catch (error) {
        signal.throwIfAborted()
        if (!tooLarge.signal.aborted && !timeout.aborted) {
          failure = new Error('Your video hit a little snag while getting ready.', { cause: error })
          continue
        }
      } finally {
        stopWatching()
        if (conversion.state !== 'done') await conversion.cancel()
      }
      signal.throwIfAborted()
      if (tooLarge.signal.aborted || (target.buffer && target.buffer.byteLength > VIDEO_LIMIT)) {
        throw new Error('Even the smaller video is too big to add. Try a shorter clip.')
      }
      if (timeout.aborted) throw new Error('Your video is taking too long to get ready. Try a shorter clip.')
      if (!target.buffer?.byteLength) throw new Error('Your video didn’t come through this time.')
      const blob = new Blob([target.buffer], { type: profile.mime })
      const encoded = new Input({ source: new BlobSource(blob), formats })
      try {
        const [playable, sounds] = await Promise.all([
          inspectEncodedVideo(blob, duration, signal), encoded.getAudioTracks(),
        ])
        verifyVideoEncoding({ ...playable, audioTracks: sounds.length }, { ...size, duration, audioTracks: audioTracks.length })
      } catch (error) {
        signal.throwIfAborted()
        failure = error instanceof Error ? error : new Error('We couldn’t check the smaller video.', { cause: error })
        continue
      } finally {
        encoded.dispose()
      }
      return { blob, ...size }
    }
    throw failure ?? new Error('This browser can’t make a smaller copy while keeping your video intact.')
  } finally {
    input.dispose()
  }
}

async function prepareVideo(
  file: File,
  signal: AbortSignal,
  onProgress?: (progress: VideoCompressionProgress) => void,
): Promise<PreparedMedia> {
  if (!isVideoMime(file.type)) throw new Error('This video is a little tricky for your browser. Try an MP4 or WebM copy.')
  if (file.size > 250_000_000) throw new Error('This video is too big to get ready here. Try one under 250 MB.')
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
    if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error('We couldn’t tell how long this video is. Try another clip.')
    const thumb = canvasFor(fitWithin(video.videoWidth, video.videoHeight, 480))
    thumb.context.drawImage(video, 0, 0, thumb.canvas.width, thumb.canvas.height)
    const preview = await encode(thumb.canvas, PREVIEW_LIMIT)
    let result: { blob: Blob; width: number; height: number } | undefined
    let reason = ''
    if (shouldCompressVideo(file.size, video.videoWidth, video.videoHeight, video.duration)) {
      try {
        result = await compressVideo(file, video, signal, onProgress)
        if (result.blob.size >= file.size) {
          result = undefined
          reason = 'We couldn’t make this video any smaller.'
        }
      } catch (error) {
        signal.throwIfAborted()
        reason = error instanceof Error && !(error instanceof TypeError)
          ? error.message
          : 'We couldn’t get a smaller copy ready. Try again in a moment.'
      }
    }
    signal.throwIfAborted()
    if (!result && file.size > VIDEO_LIMIT) {
      throw new Error(`${reason ? `${reason} ` : ''}The original is over 80 MB. Try a shorter or smaller clip.`)
    }
    const blob = result?.blob ?? file
    if (!isVideoMime(blob.type)) throw new Error('This video came out in a format we can’t use. Try another one.')
    return {
      blob, preview, filename: result ? outputName(file.name, blob.type) : file.name.slice(0, 200),
      kind: 'video', mime: blob.type, width: result?.width ?? video.videoWidth,
      height: result?.height ?? video.videoHeight, duration: video.duration,
      requiresConsent: !result,
      notice: result
        ? 'Your little video is ready! Give it a peek and a listen before adding it.'
        : reason
          ? `${reason} You can still add the original if you’d like.`
          : 'This video is ready to join the wall. Give it a peek before adding it.',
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
  if (!file.size) throw new Error('This little file is empty. Choose another one.')
  if (file.type.startsWith('video/')) return prepareVideo(file, signal, onProgress)
  if (['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/avif'].includes(file.type)) {
    return preparePhoto(file, signal)
  }
  throw new Error('We can only add photos and videos here. Pick a photo or an MP4/WebM video.')
}
