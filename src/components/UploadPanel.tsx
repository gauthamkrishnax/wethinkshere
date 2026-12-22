import { useEffect, useRef, useState } from 'react'
import { api, ApiError, sendJson, uploadBlob } from '../api'
import { prepareMedia, type PreparedMedia, type VideoCompressionProgress } from '../media'
import type { UploadStatus } from '../../shared/media'

function formatTime(seconds: number) {
  const total = Math.floor(seconds)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

export function UploadPanel({ onComplete, onClose }: { onComplete(): void; onClose(): void }) {
  const [prepared, setPrepared] = useState<PreparedMedia>()
  const [previewUrl, setPreviewUrl] = useState('')
  const [compression, setCompression] = useState<Pick<VideoCompressionProgress, 'currentTime' | 'duration'> | null>(null)
  const [busy, setBusy] = useState<'preparing' | 'uploading' | 'cancelling' | null>(null)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState(0)
  const [hasUpload, setHasUpload] = useState(false)
  const [published, setPublished] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const liveCanvas = useRef<HTMLCanvasElement>(null)
  const job = useRef<{ requestKey: string; id?: string }>({ requestKey: crypto.randomUUID() })

  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    return () => { if (previewUrl) URL.revokeObjectURL(previewUrl) }
  }, [previewUrl])

  async function prepare(file: File) {
    const current = new AbortController()
    controller.current = current
    setBusy('preparing')
    setError('')
    setCompression(null)
    let lastProgressUpdate = 0
    try {
      const result = await prepareMedia(file, current.signal, (progress: VideoCompressionProgress) => {
        const target = liveCanvas.current
        if (target) {
          if (target.width !== progress.canvas.width || target.height !== progress.canvas.height) {
            target.width = progress.canvas.width
            target.height = progress.canvas.height
          }
          target.getContext('2d')?.drawImage(progress.canvas, 0, 0)
        }
        const now = performance.now()
        if (!lastProgressUpdate || now - lastProgressUpdate >= 500 || progress.currentTime >= progress.duration) {
          lastProgressUpdate = now
          setCompression({ currentTime: progress.currentTime, duration: progress.duration })
        }
      })
      setPreviewUrl(URL.createObjectURL(result.blob))
      setPrepared(result)
    } catch (failure) {
      if (!current.signal.aborted) setError(failure instanceof Error ? failure.message : 'Media preparation failed. Please try another file.')
    } finally {
      if (!current.signal.aborted) {
        setBusy(null)
        setCompression(null)
      }
    }
  }

  async function submit() {
    if (!prepared) return
    const current = new AbortController()
    controller.current = current
    setBusy('uploading')
    setError('')
    setProgress(0)
    try {
      const state = await api<UploadStatus>('/api/uploads', {
        ...sendJson('POST', {
          requestKey: job.current.requestKey, filename: prepared.filename, kind: prepared.kind,
          mime: prepared.mime, size: prepared.blob.size, width: prepared.width,
          height: prepared.height, duration: prepared.duration,
        }),
        signal: current.signal,
      })
      job.current.id = state.id
      setHasUpload(true)
      if (state.state === 'deleting') throw new Error('This upload is being removed. Discard it and choose the file again.')
      if (state.uploading) throw new Error('An earlier upload is still processing. Wait and retry, or discard it and start again.')
      const total = prepared.blob.size + prepared.preview.size
      if (state.state !== 'ready') {
        if (!state.mediaUploaded) {
          await uploadBlob(`/api/uploads/${state.id}/media`, prepared.blob, current.signal,
            sent => setProgress(Math.round(sent / total * 100)))
        }
        if (!state.previewUploaded) {
          await uploadBlob(`/api/uploads/${state.id}/preview`, prepared.preview, current.signal,
            sent => setProgress(Math.round((prepared.blob.size + sent) / total * 100)))
        }
      }
      setProgress(100)
      await api(`/api/uploads/${state.id}/finalize`, { method: 'POST', signal: current.signal })
      setPublished(true)
      onComplete()
    } catch (failure) {
      if (!current.signal.aborted) {
        setError(failure instanceof ApiError && failure.status === 413
          ? prepared.kind === 'video'
            ? 'This connection rejected the video because it is too large. Try trimming or compressing it, then choose the smaller copy.'
            : 'This connection rejected the photo because it is too large. Choose a smaller copy.'
          : failure instanceof Error ? failure.message : 'Upload failed. Your local file is unchanged. Please retry.')
      }
    } finally {
      if (!current.signal.aborted) setBusy(null)
    }
  }

  async function cancel() {
    if (published) { onComplete(); return }
    controller.current?.abort()
    setBusy('cancelling')
    setError('')
    try {
      if (job.current.id) await api(`/api/uploads/${job.current.id}`, { method: 'DELETE' })
      onClose()
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) setPublished(true)
      setError(failure instanceof Error ? failure.message : 'Cancellation cleanup failed. Retry discarding this upload.')
      setBusy(null)
    }
  }

  return <section className="upload-panel" aria-label="Add a memory">
    <div className="section-title"><h2>Add a memory</h2>
      <button className="icon-button" onClick={cancel} disabled={busy === 'cancelling'} aria-label="Discard upload and close">x</button>
    </div>
    {!prepared && <label className={`file-picker ${busy ? 'is-busy' : ''}`}>
      <span className="upload-symbol" aria-hidden="true">+</span>
      <strong>{busy === 'preparing' ? 'Getting your moment ready...' : 'Pick a little moment'}</strong>
      <span className="fine-print">A photo or a short video</span>
      <input aria-label="Choose a photo or video" type="file"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,video/mp4,video/webm"
        disabled={!!busy} onChange={event => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void prepare(file)
        }} />
    </label>}
    {busy === 'preparing' && compression && <div className="compression-status">
      <div className="prepared-preview compression-preview">
        <canvas ref={liveCanvas} aria-hidden="true" />
      </div>
      <div className="upload-progress" role="status">
        <progress max={compression.duration} value={compression.currentTime} />
        <span>Compressing video — {formatTime(compression.currentTime)} / {formatTime(compression.duration)}. Preview is muted; sound is kept. Keep this screen open.</span>
      </div>
    </div>}
    {prepared && <div className="prepared-memory">
      <div className="prepared-preview">{prepared.kind === 'photo'
        ? <img src={previewUrl} alt="Selected memory preview" />
        : <video src={previewUrl} controls playsInline preload="metadata" />}</div>
      <div className="preparation-detail">
        <h3>A little moment worth keeping</h3>
        {prepared.notice && <p className="fine-print">{prepared.notice}</p>}
        {prepared.requiresConsent && <p className="fine-print">The original may still include details like where it was taken.</p>}
        {busy === 'uploading' && <div className="upload-progress" role="status"><progress max={100} value={progress} /><span>{progress === 100 ? 'Finishing your memory...' : `Uploading ${progress}%`}</span></div>}
        <div className="actions">
          <button className="primary-button" disabled={!!busy} onClick={submit}>
            {busy === 'uploading' ? 'Adding your memory...' : prepared.requiresConsent
              ? hasUpload ? 'Retry adding original' : 'Add original'
              : hasUpload ? 'Retry adding memory' : 'Add to our wall'}
          </button>
          <button className="text-button" disabled={busy === 'cancelling'} onClick={cancel}>{published ? 'Close' : busy ? 'Cancel' : 'Discard'}</button>
        </div>
      </div>
    </div>}
    {error && <p className="error-message" role="alert">{error}</p>}
    {busy === 'preparing' && <button className="text-button" onClick={cancel}>Cancel preparation</button>}
  </section>
}
