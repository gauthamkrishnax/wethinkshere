import { useEffect, useRef, useState } from 'react'
import type { Catalogue, MediaItem } from '../../shared/media'
import { api, sendJson } from '../api'
import { Heart } from './Brand'
import { UploadPanel } from './UploadPanel'

const date = (timestamp: number) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(timestamp)

function Viewer({ item, onClose, onUpdated, onDeleted }: {
  item: MediaItem; onClose(): void; onUpdated(item: MediaItem): void; onDeleted(): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [caption, setCaption] = useState(item.caption)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  async function saveCaption() {
    setBusy(true)
    setError('')
    try {
      onUpdated(await api<MediaItem>(`/api/media/${item.id}`, sendJson('PATCH', { caption })))
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save your caption. Please retry.')
    } finally { setBusy(false) }
  }

  async function remove() {
    if (!window.confirm('Delete this memory and its preview? This cannot be undone. Your local original is not affected.')) return
    setBusy(true)
    setError('')
    try {
      await api(`/api/media/${item.id}`, { method: 'DELETE' })
      onDeleted()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Deletion failed. Please retry.')
    } finally { setBusy(false) }
  }

  return <dialog ref={dialog} className="viewer" onClose={() => { if (!dialog.current?.open) onClose() }} aria-label="Memory viewer">
    <div className="viewer-toolbar"><span>{date(item.createdAt)}</span><button className="icon-button" onClick={onClose} aria-label="Close memory viewer" autoFocus>x</button></div>
    <div className="viewer-media">
      {item.kind === 'photo'
        ? <img src={item.url} alt={item.caption || 'Shared photo'} onError={() => setError('This photo could not be loaded. Check your connection or unlock your space again.')} />
        : <video src={item.url} poster={item.previewUrl} controls playsInline preload="metadata" onError={() => setError('This video could not be played. Check your session, connection, and browser codec support.')} />}
    </div>
    <div className="viewer-detail">
      <label className="field-label" htmlFor="edit-caption">The story behind this moment</label>
      <textarea id="edit-caption" rows={2} value={caption} maxLength={500} onChange={event => setCaption(event.target.value)} disabled={busy} />
      <div className="actions">
        <button className="primary-button small" onClick={saveCaption} disabled={busy || caption.trim() === item.caption}>{busy ? 'Working...' : 'Save caption'}</button>
        <a className="text-button" href={item.url} download={item.filename}>Download</a>
        <button className="text-button danger" onClick={remove} disabled={busy}>Delete memory</button>
      </div>
      {error && <p className="error-message" role="alert">{error}</p>}
    </div>
  </dialog>
}

export function Wall() {
  const [items, setItems] = useState<MediaItem[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [showUpload, setShowUpload] = useState(false)
  const [selected, setSelected] = useState<MediaItem | null>(null)
  const [notice, setNotice] = useState('')
  const currentRequest = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    currentRequest.current = controller
    api<Catalogue>('/api/media', { signal: controller.signal }).then(page => {
      setItems(page.items)
      setCursor(page.nextCursor)
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'The wall could not be loaded.')
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [revision])

  function refresh() {
    setLoading(true)
    setLoadingMore(false)
    setError('')
    setItems([])
    setCursor(null)
    setRevision(value => value + 1)
  }

  async function loadMore() {
    if (!cursor || !currentRequest.current) return
    const signal = currentRequest.current.signal
    setLoadingMore(true)
    setError('')
    try {
      const page = await api<Catalogue>(`/api/media?cursor=${encodeURIComponent(cursor)}`, { signal })
      setItems(previous => [...previous, ...page.items.filter(item => !previous.some(existing => existing.id === item.id))])
      setCursor(page.nextCursor)
    } catch (failure) {
      if (!signal.aborted) setError(failure instanceof Error ? failure.message : 'More memories could not be loaded.')
    } finally { if (!signal.aborted) setLoadingMore(false) }
  }

  return <main className="wall">
    <section className="wall-heading">
      <div><p className="eyebrow"><span className="tiny-line" /> A LITTLE WORLD, JUST FOR US</p>
        <h1>A place for<br /><em>our memories.</em></h1>
        <p className="intro">The big adventures. The ordinary Tuesdays.<br className="desktop-break" /> All the little things that make us, us.</p></div>
      <button className="primary-button add-button" onClick={() => setShowUpload(true)} disabled={showUpload}><span aria-hidden="true">+</span> Add a memory</button>
      <span className="heading-decoration" aria-hidden="true"><Heart /></span>
    </section>
    {showUpload && <UploadPanel onClose={() => setShowUpload(false)} onComplete={() => {
      setShowUpload(false)
      setNotice('A new little moment, kept.')
      refresh()
    }} />}
    <div className="wall-divider"><h2>Our wall<span className="count">{items.length}{cursor ? '+' : ''}</span></h2>
      <span className="private-label"><span aria-hidden="true" className="status-dot" /> Only the two of us</span></div>
    {notice && <p role="status" className="success-message">{notice}<button className="text-button" onClick={() => setNotice('')} aria-label="Dismiss notification">x</button></p>}
    {error && <div className="error-message" role="alert">{error} <button className="text-button" onClick={refresh}>Reload wall</button></div>}
    {loading && <div className="wall-state" role="status"><span className="loading-dot" /> Gathering our memories...</div>}
    {!loading && !error && items.length === 0 && <section className="empty-wall">
      <div className="empty-art" aria-hidden="true"><div className="paper-photo back" /><div className="paper-photo front"><Heart /><span>us, always.</span></div><span className="art-spark">+</span></div>
      <p className="eyebrow">EVERY STORY STARTS SOMEWHERE</p>
      <h2>This is where we keep the good stuff.</h2>
      <p>A photo, a tiny clip, a moment you never want to forget.<br />Add our first memory and make this place ours.</p>
      <button className="text-button red-link" onClick={() => setShowUpload(true)} disabled={showUpload}>Add our first memory <span aria-hidden="true">+</span></button>
    </section>}
    <div className="media-grid">{items.map(item => <article className="memory-card" key={item.id}>
      <button className="memory-image" style={{ aspectRatio: `${item.width} / ${item.height}` }} onClick={() => setSelected(item)} aria-label={`Open ${item.kind}: ${item.caption || item.filename}`}>
        <img src={item.previewUrl} alt={item.caption || 'Shared memory'} loading="lazy" decoding="async" onError={event => {
          event.currentTarget.style.opacity = '0.2'
          event.currentTarget.alt = 'Preview unavailable. Open to retry or check your session.'
        }} />
        {item.kind === 'video' && <span className="video-badge"><span aria-hidden="true">PLAY</span><span className="sr-only">Video</span> {item.duration ? `${Math.floor(item.duration / 60)}:${String(Math.floor(item.duration % 60)).padStart(2, '0')}` : ''}</span>}
        <span className="card-heart" aria-hidden="true"><Heart /></span>
      </button>
      <div className="memory-detail"><p>{item.caption || (item.kind === 'photo' ? 'A little moment.' : 'A moment in motion.')}</p><time dateTime={new Date(item.createdAt).toISOString()}>{date(item.createdAt)}</time></div>
    </article>)}</div>
    {cursor && <div className="load-more"><button className="secondary-button" disabled={loadingMore} onClick={loadMore}>{loadingMore ? 'Loading...' : 'More of our story'}</button></div>}
    <footer className="wall-footer"><Heart /><span>A small space for a life together.</span><span className="footer-note">Made for just us two.</span></footer>
    {selected && <Viewer key={selected.id} item={selected} onClose={() => setSelected(null)} onUpdated={updated => {
      setItems(previous => previous.map(item => item.id === updated.id ? updated : item))
      setSelected(updated)
    }} onDeleted={() => {
      setItems(previous => previous.filter(item => item.id !== selected.id))
      setSelected(null)
      setNotice('Memory deleted. Your local original is unchanged.')
    }} />}
  </main>
}
