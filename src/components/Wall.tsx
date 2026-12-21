import { useEffect, useRef, useState } from 'react'
import type { Catalogue, MediaItem } from '../../shared/media'
import { api, sendJson } from '../api'
import { Brand } from './Brand'
import { MemoryGallery } from './MemoryGallery'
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
      <label className="field-label" htmlFor="edit-caption">Caption</label>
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

export function Wall({ onLogout, loggingOut }: { onLogout(): void; loggingOut: boolean }) {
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
    <header className="wall-heading">
      <Brand />
      <div className="wall-controls">
        <button className="text-button" onClick={onLogout} disabled={loggingOut}>{loggingOut ? 'Logging out...' : 'Log out'}</button>
        <button className="primary-button add-button" onClick={() => setShowUpload(true)} disabled={showUpload} aria-label="Add a memory"><span aria-hidden="true">+</span></button>
      </div>
    </header>
    {showUpload && <UploadPanel onClose={() => setShowUpload(false)} onComplete={() => {
      setShowUpload(false)
      setNotice('Memory added.')
      refresh()
    }} />}
    {notice && <p role="status" className="success-message">{notice}<button className="text-button" onClick={() => setNotice('')} aria-label="Dismiss notification">x</button></p>}
    {error && <div className="error-message" role="alert">{error} <button className="text-button" onClick={refresh}>Reload wall</button></div>}
    {loading && <div className="wall-state" role="status">Loading...</div>}
    {!loading && !error && !showUpload && items.length === 0 &&
      <button className="empty-wall" onClick={() => setShowUpload(true)}><span aria-hidden="true">+</span> Add the first memory</button>}
    {items.length > 0 && <MemoryGallery items={items} suspended={showUpload || selected !== null} onOpen={setSelected} />}
    {cursor && <div className="load-more"><button className="secondary-button" disabled={loadingMore} onClick={loadMore}>{loadingMore ? 'Loading...' : 'Load more'}</button></div>}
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
