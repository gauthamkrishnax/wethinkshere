import { useEffect, useRef, useState } from 'react'
import { api, ApiError, sendJson, uploadBlob } from '../api'
import { prepareMedia, type PreparedMedia } from '../media'
import type { MediaItem, UploadStatus } from '../../shared/media'

const bytes = (size: number) => size < 1_000_000 ? `${(size / 1000).toFixed(1)} KB` : `${(size / 1_000_000).toFixed(1)} MB`

export function UploadPanel({ onComplete, onClose }: { onComplete(): void; onClose(): void }) {
  const [prepared, setPrepared] = useState<PreparedMedia>()
  const [previewUrl, setPreviewUrl] = useState('')
  const [busy, setBusy] = useState<'preparing' | 'uploading' | 'cancelling' | null>(null)
  const [error, setError] = useState('')
  const [caption, setCaption] = useState('')
  const [consent, setConsent] = useState(false)
  const [optimizeVideo, setOptimizeVideo] = useState(false)
  const [progress, setProgress] = useState(0)
  const [hasUpload, setHasUpload] = useState(false)
  const [published, setPublished] = useState(false)
  const controller = useRef<AbortController | null>(null)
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
    setConsent(false)
    try {
      const result = await prepareMedia(file, current.signal, optimizeVideo)
      setPreviewUrl(URL.createObjectURL(result.blob))
      setPrepared(result)
    } catch (failure) {
      if (!current.signal.aborted) setError(failure instanceof Error ? failure.message : 'Media preparation failed. Please try another file.')
    } finally {
      if (!current.signal.aborted) setBusy(null)
    }
  }

  async function submit() {
    if (!prepared || (prepared.requiresConsent && !consent)) return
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
          height: prepared.height, duration: prepared.duration, caption,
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
      const memory = await api<MediaItem>(`/api/uploads/${state.id}/finalize`, { method: 'POST', signal: current.signal })
      setPublished(true)
      if (memory.caption !== caption.trim()) {
        await api(`/api/media/${memory.id}`, { ...sendJson('PATCH', { caption }), signal: current.signal })
      }
      onComplete()
    } catch (failure) {
      if (!current.signal.aborted) setError(failure instanceof Error ? failure.message : 'Upload failed. Your local file is unchanged. Please retry.')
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
    <div className="section-title"><div><p className="eyebrow">MAKE ROOM FOR A MOMENT</p><h2>Add a memory</h2></div>
      <button className="icon-button" onClick={cancel} disabled={busy === 'cancelling'} aria-label="Discard upload and close">x</button>
    </div>
    {!prepared && <>
      <label className="check-label"><input type="checkbox" checked={optimizeVideo} onChange={event => setOptimizeVideo(event.target.checked)} disabled={!!busy} />
        Try experimental video compression (supported browsers only; runs in real time)</label>
      <label className={`file-picker ${busy ? 'is-busy' : ''}`}>
        <span className="upload-symbol" aria-hidden="true">+</span>
        <strong>{busy === 'preparing' ? 'Preparing your memory...' : 'Choose a photo or short video'}</strong>
        <span>Photos are optimized here, on your device.</span>
        <span className="fine-print">JPEG, PNG, WebP, supported HEIC/AVIF, MP4 or WebM</span>
        <input aria-label="Choose a photo or video" type="file"
          accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,video/mp4,video/webm"
          disabled={!!busy} onChange={event => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void prepare(file)
          }} />
      </label>
    </>}
    {prepared && <div className="prepared-memory">
      <div className="prepared-preview">{prepared.kind === 'photo'
        ? <img src={previewUrl} alt="Selected memory preview" />
        : <video src={previewUrl} controls playsInline preload="metadata" />}</div>
      <div className="preparation-detail">
        <span className="tag">{prepared.kind === 'photo' ? 'PHOTO' : 'SHORT VIDEO'}</span>
        <h3>{prepared.filename}</h3>
        <p>{bytes(prepared.sourceSize)} source <span aria-hidden="true">/</span> <strong>{bytes(prepared.blob.size)} selected</strong></p>
        <p className="fine-print">{prepared.note}</p>
        {prepared.requiresConsent && <label className="check-label consent"><input type="checkbox" checked={consent} disabled={!!busy} onChange={event => setConsent(event.target.checked)} />
          I understand and want to upload the original.</label>}
        <label className="field-label" htmlFor="new-caption">A few words, if you like</label>
        <textarea id="new-caption" rows={2} maxLength={500} placeholder="A little moment worth keeping..." value={caption}
          disabled={!!busy} onChange={event => setCaption(event.target.value)} />
        {busy === 'uploading' && <div className="upload-progress" role="status"><progress max={100} value={progress} /><span>{progress === 100 ? 'Finishing your memory...' : `Uploading ${progress}%`}</span></div>}
        <div className="actions">
          <button className="primary-button" disabled={!!busy || (prepared.requiresConsent && !consent)} onClick={submit}>
            {busy === 'uploading' ? 'Adding your memory...' : hasUpload ? 'Retry adding memory' : 'Add to our wall'}
          </button>
          <button className="text-button" disabled={busy === 'cancelling'} onClick={cancel}>{published ? 'Close' : busy ? 'Cancel' : 'Discard'}</button>
        </div>
      </div>
    </div>}
    {error && <p className="error-message" role="alert">{error}</p>}
    <p className="fine-print upload-footnote">Selected photos up to 25 MB; videos up to 80 MB. One version plus its preview is stored. Your local original stays untouched.</p>
    {busy === 'preparing' && <button className="text-button" onClick={cancel}>Cancel preparation</button>}
  </section>
}
