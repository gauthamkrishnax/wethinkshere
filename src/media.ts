import { isPhotoMime, isVideoMime, PHOTO_LIMIT, VIDEO_LIMIT, PREVIEW_LIMIT, type MediaKind, type MediaMime } from '../shared/media'
import {
  AUDIO_BITRATE, fitWithin, selectPhotoVersion, selectVideoMime, shouldCompressVideo,
  VIDEO_BITRATE, VIDEO_LEAD_IN_MS, verifyVideoEncoding, videoEncodingSize,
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

function hasCapture(video: HTMLVideoElement): video is HTMLVideoElement & { captureStream(): MediaStream } {
  return 'captureStream' in video && typeof video.captureStream === 'function'
}

async function verifyEncodedVideo(
  blob: Blob, expected: { width: number; height: number; duration: number; leadIn: number }, signal: AbortSignal,
): Promise<void> {
  const url = URL.createObjectURL(blob)
  const probe = document.createElement('video')
  probe.muted = true
  probe.preload = 'auto'
  let captured: MediaStream | undefined
  try {
    try {
      const loaded = videoEvent(probe, 'loadeddata', signal)
      probe.src = url
      probe.load()
      await loaded
      const seek = videoEvent(probe, 'seeked', signal)
      probe.currentTime = expected.duration / 2
      await seek
      captured = hasCapture(probe) ? probe.captureStream() : undefined
    } catch (error) {
      signal.throwIfAborted()
      throw new Error('We couldn’t check that your little video still plays and sounds right.', { cause: error })
    }
    verifyVideoEncoding({
      width: probe.videoWidth, height: probe.videoHeight, duration: probe.duration,
      audioTracks: captured?.getAudioTracks().length ?? 0,
    }, expected)
  } finally {
    captured?.getTracks().forEach(track => track.stop())
    probe.removeAttribute('src')
    probe.load()
    URL.revokeObjectURL(url)
  }
}

async function resumeAudio(context: AudioContext): Promise<boolean> {
  if (context.state === 'running') return true
  // resume() stays pending without user activation, so do not wait on it indefinitely.
  await Promise.race([context.resume().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 2000))])
  return (context.state as AudioContextState) === 'running'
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
    throw new Error('This browser can’t make a smaller video just yet. You can still add the original.')
  }
  if (video.duration > 120) throw new Error('This video is a bit long to get ready here. Try a clip under two minutes.')
  if (video.currentTime !== 0) {
    const seek = videoEvent(video, 'seeked', signal)
    video.currentTime = 0
    await seek
  }
  const { canvas, context } = canvasFor(videoEncodingSize(video.videoWidth, video.videoHeight))
  if (typeof canvas.captureStream !== 'function') {
    throw new Error('This browser can’t make a smaller video just yet. You can still add the original.')
  }
  const source = video.captureStream()
  const audio = source.getAudioTracks()
  if (!audio.length) {
    source.getTracks().forEach(track => track.stop())
    throw new Error('We couldn’t keep this video’s sound safe while making it smaller. You can still add the original.')
  }
  let audioContext: AudioContext | undefined
  let stream: MediaStream | undefined
  let frame = 0
  try {
    // A paused video produces no audio samples, so mix it into a continuous (silent until playback)
    // track. That keeps audio aligned with the recorded first-frame lead-in.
    audioContext = new AudioContext()
    const mix = audioContext.createMediaStreamDestination()
    audioContext.createMediaStreamSource(new MediaStream(audio)).connect(mix)
    const silence = audioContext.createConstantSource()
    silence.offset.value = 0
    silence.connect(mix)
    silence.start()
    if (!await resumeAudio(audioContext)) {
      throw new Error('We couldn’t keep this video’s sound safe while making it smaller. You can still add the original.')
    }
    stream = canvas.captureStream(30)
    mix.stream.getAudioTracks().forEach(track => stream?.addTrack(track))
    const recorder = new MediaRecorder(stream, {
      mimeType: mime, videoBitsPerSecond: VIDEO_BITRATE, audioBitsPerSecond: AUDIO_BITRATE,
    })
    const chunks: Blob[] = []
    let size = 0
    let recordingStarted = 0
    let leadIn = 0
    const blob = await new Promise<Blob>((resolve, reject) => {
      let preRoll: ReturnType<typeof setTimeout> | undefined
      const finish = (error?: Error) => {
        clearTimeout(timer)
        clearTimeout(preRoll)
        video.removeEventListener('playing', playing)
        video.removeEventListener('ended', ended)
        video.removeEventListener('error', failed)
        signal.removeEventListener('abort', aborted)
        video.pause()
        if (error) reject(error)
        if (recorder.state !== 'inactive') recorder.stop()
      }
      const ended = () => finish()
      const failed = () => finish(new Error('Your video hit a little snag while getting ready.'))
      const aborted = () => finish(new DOMException('Getting your memory ready was cancelled.', 'AbortError'))
      const timer = setTimeout(
        () => finish(new Error('Your video is taking too long to get ready. Try a shorter clip.')),
        (video.duration + 30) * 1000 + VIDEO_LEAD_IN_MS,
      )
      recorder.ondataavailable = event => {
        size += event.data.size
        if (size > VIDEO_LIMIT) { finish(new Error('Even the smaller video is too big to add. Try a shorter clip.')); return }
        if (event.data.size) chunks.push(event.data)
      }
      recorder.onerror = failed
      recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType.split(';')[0] }))
      // Phone encoders can take a moment to start. Record the paused first frame before playback so
      // that start-up delay becomes a brief hold instead of cutting off the beginning of the clip.
      // (Chrome delays the recorder's start event until audio flows, so it cannot gate playback.)
      const startPlayback = () => {
        video.play().catch(error => finish(new Error('Your video wouldn’t play while getting ready. You can still add the original.', { cause: error })))
      }
      const playing = () => { leadIn = (performance.now() - recordingStarted) / 1000 }
      const progress = () => onProgress?.({ canvas, currentTime: video.currentTime, duration: video.duration })
      video.addEventListener('playing', playing, { once: true })
      video.addEventListener('ended', ended, { once: true })
      video.addEventListener('error', failed, { once: true })
      signal.addEventListener('abort', aborted, { once: true })
      const draw = () => {
        try {
          context.drawImage(video, 0, 0, canvas.width, canvas.height)
          progress()
          frame = requestAnimationFrame(draw)
        } catch (error) {
          finish(new Error('Your video hit a little snag while getting ready.', { cause: error }))
        }
      }
      try {
        draw()
        recordingStarted = performance.now()
        recorder.start()
        preRoll = setTimeout(startPlayback, VIDEO_LEAD_IN_MS)
      } catch (error) {
        finish(new Error('Your video wouldn’t start getting ready. You can still add the original.', { cause: error }))
      }
    })
    signal.throwIfAborted()
    if (blob.size === 0) throw new Error('Your video didn’t come through this time. Try again or add the original.')
    await verifyEncodedVideo(blob, {
      width: canvas.width, height: canvas.height, duration: video.duration, leadIn,
    }, signal)
    return { blob, width: canvas.width, height: canvas.height }
  } finally {
    cancelAnimationFrame(frame)
    stream?.getTracks().forEach(track => track.stop())
    source.getTracks().forEach(track => track.stop())
    void audioContext?.close().catch(() => undefined)
    video.pause()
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
        result = await compressVideo(video, signal, onProgress)
        if (result.blob.size >= file.size) {
          result = undefined
          reason = 'We couldn’t make this video any smaller.'
        }
      } catch (error) {
        signal.throwIfAborted()
        reason = error instanceof Error ? error.message : 'Something got in the way while we made your video smaller.'
      }
    }
    signal.throwIfAborted()
    if (!result && file.size > VIDEO_LIMIT) {
      throw new Error(`${reason ? `${reason} ` : ''}This video is still too big to add. Try a shorter clip.`)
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
