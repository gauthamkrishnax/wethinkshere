import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEventHandler } from 'react'
import { wallItemKey, type Catalogue, type MediaItem, type NoteItem, type WallItem } from '../../shared/media'
import { api } from '../api'
import { shuffleMemories } from '../gallery-layout'
import { createInteractionSounds, type InteractionSound } from '../interaction-sounds'
import { disablePush, enablePush, syncPush, type PushState } from '../push'
import { zoomClose, zoomOpen } from '../viewer-zoom'
import { Brand } from './Brand'
import { LittleUsEntrance } from './LittleUs'
import { MemoryGallery } from './MemoryGallery'
import { UploadPanel } from './UploadPanel'
import { NoteComposer } from './NoteComposer'
import { NoteViewer } from './NoteViewer'

function memoryTile(id: string) {
  return document.querySelector(`[data-memory-kind="media"][data-memory-id="${CSS.escape(id)}"] .memory-image`)
}

function Viewer({ item, onClose, onDeleted }: {
  item: MediaItem; onClose(): void; onDeleted(): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const media = useRef<HTMLDivElement>(null)
  const closing = useRef(false)
  const aspect = (item.width || 1) / (item.height || 1)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [photoLoaded, setPhotoLoaded] = useState(false)
  // Open before paint so the zoom starts from the tile without a flash.
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    zoomOpen(element, media.current!, memoryTile(item.id), aspect)
    return () => element.close()
  }, [item.id, aspect])

  async function close() {
    if (closing.current) return
    closing.current = true
    await zoomClose(dialog.current!, media.current!, memoryTile(item.id), aspect)
    onClose()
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

  return <dialog ref={dialog} className="viewer" aria-label="Memory viewer"
    onCancel={event => { event.preventDefault(); close() }}
    onClose={() => { if (!dialog.current?.open) onClose() }}>
    <div className="viewer-toolbar">
      <button className="icon-button viewer-close" onClick={close} aria-label="Close memory viewer" autoFocus>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="m6 6 12 12M18 6 6 18" />
        </svg>
      </button>
    </div>
    <div className="viewer-media" ref={media}>
      {item.kind === 'photo'
        ? <img src={item.url} alt={item.caption || 'Shared photo'}
          style={photoLoaded ? undefined : { backgroundImage: `url("${item.previewUrl}")` }}
          onLoad={() => setPhotoLoaded(true)} onError={() => setError('This photo could not be loaded. Check your connection or unlock your space again.')} />
        : <video src={item.url} poster={item.previewUrl} controls playsInline preload="metadata" onError={() => setError('This video could not be played. Check your session, connection, and browser codec support.')} />}
    </div>
    <div className="viewer-detail">
      <div className="viewer-actions">
        <a className="text-button viewer-download" href={item.url} download={item.filename}>Download</a>
        <button className="text-button viewer-delete" onClick={remove} disabled={busy}>Delete memory</button>
      </div>
      {error && <p className="error-message" role="alert">{error}</p>}
    </div>
  </dialog>
}

export function Wall({ onNavigate, onLogout, loggingOut }: {
  onNavigate: MouseEventHandler<HTMLAnchorElement>; onLogout(): void; loggingOut: boolean
}) {
  const [batches, setBatches] = useState<WallItem[][]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [paginationError, setPaginationError] = useState('')
  const [revision, setRevision] = useState(0)
  const [showUpload, setShowUpload] = useState(false)
  const [showNoteComposer, setShowNoteComposer] = useState(false)
  const [selected, setSelected] = useState<WallItem | null>(null)
  const [notice, setNotice] = useState('')
  const [sounds] = useState(createInteractionSounds)
  const [soundEnabled, setSoundEnabled] = useState(sounds.enabled)
  const [soundNotice, setSoundNotice] = useState('')
  const [push, setPush] = useState<PushState>('unsupported')
  const [pushBusy, setPushBusy] = useState(false)
  const [pushNotice, setPushNotice] = useState('')
  const currentRequest = useRef<AbortController | null>(null)
  const pendingBatch = useRef<AbortSignal | null>(null)
  const hasItems = batches.some(batch => batch.length > 0)

  useEffect(() => sounds.stop, [sounds])

  useEffect(() => {
    let active = true
    syncPush().then(state => { if (active) setPush(state) }).catch(failure => {
      console.warn('Could not refresh notifications for this device.', failure)
      if (active) {
        setPush('off')
        setPushNotice('Notifications could not be refreshed on this device. Tap the bell to turn them on again.')
      }
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    currentRequest.current = controller
    api<Catalogue>('/api/media', { signal: controller.signal }).then(page => {
      if (controller.signal.aborted) return
      setBatches(page.items.length ? [shuffleMemories(page.items)] : [])
      setCursor(page.nextCursor)
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'The wall could not be loaded.')
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [revision])

  function playSound(cue: InteractionSound) {
    void sounds.play(cue).catch(failure => {
      console.warn('Could not play an interaction sound.', failure)
      setSoundNotice('Interaction sounds are unavailable right now. Try toggling sound off and back on.')
    })
  }

  function toggleSound() {
    const enabled = !soundEnabled
    const saved = sounds.setEnabled(enabled)
    setSoundEnabled(enabled)
    setSoundNotice(saved ? '' : 'This browser could not save your sound setting. It applies until you leave the wall.')
    if (enabled) playSound('add')
  }

  async function togglePush() {
    if (push === 'unsupported') {
      setPushNotice('This browser cannot show notifications. On Android, open the site in Chrome and install it to your home screen.')
      return
    }
    if (push === 'blocked') {
      setPushNotice('Notifications are blocked for this site. Allow them in your browser’s site settings, then tap the bell again.')
      setPush(await syncPush().catch(() => 'blocked' as const))
      return
    }
    setPushBusy(true)
    setPushNotice('')
    try {
      if (push === 'on') {
        await disablePush()
        setPush('off')
      } else {
        await enablePush()
        setPush('on')
        setPushNotice('Notifications are on for this device.')
      }
    } catch (failure) {
      setPushNotice(failure instanceof Error ? failure.message : 'Notifications could not be changed. Please retry.')
      if (Notification.permission === 'denied') setPush('blocked')
    } finally { setPushBusy(false) }
  }

  function openAddPanel() {
    playSound('add')
    setShowUpload(true)
  }

  function refresh() {
    currentRequest.current?.abort()
    setLoading(true)
    setLoadingMore(false)
    setError('')
    setPaginationError('')
    setBatches([])
    setCursor(null)
    setRevision(value => value + 1)
  }

  const loadMore = useCallback(async () => {
    const signal = currentRequest.current?.signal
    if (!cursor || !signal || signal.aborted || pendingBatch.current === signal) return
    pendingBatch.current = signal
    setLoadingMore(true)
    setPaginationError('')
    try {
      const page = await api<Catalogue>(`/api/media?cursor=${encodeURIComponent(cursor)}`, { signal })
      if (signal.aborted) return
      if (page.nextCursor === cursor) throw new Error('The catalogue did not advance. Retry loading memories.')
      const batch = shuffleMemories(page.items)
      setBatches(previous => {
        const ids = new Set(previous.flatMap(items => items.map(wallItemKey)))
        const unique = batch.filter(item => {
          const key = wallItemKey(item)
          if (ids.has(key)) return false
          ids.add(key)
          return true
        })
        return unique.length ? [...previous, unique] : previous
      })
      setCursor(page.nextCursor)
    } catch (failure) {
      if (!signal.aborted) setPaginationError(failure instanceof Error ? failure.message : 'More memories could not be loaded.')
    } finally {
      if (pendingBatch.current === signal) pendingBatch.current = null
      if (!signal.aborted) setLoadingMore(false)
    }
  }, [cursor])

  return <main className="wall">
    <header className="wall-heading">
      <Brand />
      <div className="wall-controls">
        <div className="wall-utilities">
          <button className="icon-button" type="button" onClick={toggleSound}
            aria-label="Interaction sounds" aria-pressed={soundEnabled}
            title={soundEnabled ? 'Mute interaction sounds' : 'Enable interaction sounds'}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M11 5 6 9H3v6h3l5 4z" />
              {soundEnabled ? <path d="M15 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12" /> : <path d="m16 9 5 6m0-6-5 6" />}
            </svg>
          </button>
          <button className="icon-button" type="button" onClick={() => void togglePush()} disabled={pushBusy}
            aria-label="New memory and chat notifications" aria-pressed={push === 'on'}
            title={push === 'on' ? 'Turn off notifications on this device' : 'Get notified about new memories and chats'}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zm4 4a2 2 0 0 0 4 0" />
              {push !== 'on' && <path d="m4 4 16 16" />}
            </svg>
          </button>
          <button className="icon-button" type="button" onClick={onLogout} disabled={loggingOut}
            aria-label={loggingOut ? 'Logging out...' : 'Log out'} title="Log out">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M10 17v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v2m4 0 5 5-5 5m5-5H8" />
            </svg>
          </button>
        </div>
        <button className="primary-button add-button" type="button" onClick={openAddPanel}
          disabled={showUpload || showNoteComposer} aria-label="Add a memory" title="Add a memory">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </div>
    </header>
    {soundNotice && <p className="fine-print" role="status">{soundNotice}</p>}
    {pushNotice && <p className="fine-print" role="status">{pushNotice}</p>}
    {showUpload && <UploadPanel onWriteNote={() => {
      setShowUpload(false)
      setShowNoteComposer(true)
    }} onClose={() => setShowUpload(false)} onComplete={() => {
      playSound('saved')
      setShowUpload(false)
      setNotice('A little moment saved.')
      refresh()
    }} />}
    {showNoteComposer && <NoteComposer onBack={() => {
      setShowNoteComposer(false)
      setShowUpload(true)
    }} onSaved={() => {
      playSound('saved')
      setShowNoteComposer(false)
      setNotice('A little note saved.')
      refresh()
    }} />}
    {notice && <p role="status" className="success-message">{notice}<button className="text-button" onClick={() => setNotice('')} aria-label="Dismiss notification">x</button></p>}
    {error && <div className="error-message" role="alert">{error} <button className="text-button" onClick={refresh}>Reload wall</button></div>}
    {loading && <div className="wall-state" role="status">Loading...</div>}
    {!loading && !error && !showUpload && !showNoteComposer && !hasItems && !cursor &&
      <>
        <button className="empty-wall" onClick={openAddPanel}><span aria-hidden="true">+</span> Add the first memory</button>
        <div className="little-us-solo"><LittleUsEntrance onNavigate={onNavigate} /></div>
      </>}
    {(hasItems || cursor) && <MemoryGallery batches={batches}
      lead={<LittleUsEntrance onNavigate={onNavigate} />}
      moreComing={Boolean(cursor) && !paginationError} paused={showUpload || showNoteComposer || Boolean(selected)}
      onNearEnd={cursor && !loadingMore && !paginationError && !showUpload && !showNoteComposer && !selected ? loadMore : undefined}
      onOpen={item => { playSound('open'); setSelected(item) }} />}
    {loadingMore && <p className="pagination-status fine-print" role="status">Loading more memories...</p>}
    {paginationError && <div className="pagination-status error-message">
      <span role="alert">{paginationError}</span> <button className="text-button" onClick={loadMore}>Retry</button>
    </div>}
    {selected?.kind === 'note' && <NoteViewer key={selected.id} note={selected} onClose={() => setSelected(null)}
      onUpdated={(updated: NoteItem) => {
        playSound('saved')
        setBatches(previous => previous.map(batch => batch.map(item =>
          item.kind === 'note' && item.id === updated.id ? updated : item)))
        setSelected(updated)
      }}
      onDeleted={() => {
        setBatches(previous => previous.map(batch => batch.filter(item =>
          item.kind !== 'note' || item.id !== selected.id)))
        setSelected(null)
        setNotice('Your note has been taken off the wall.')
      }} />}
    {selected && selected.kind !== 'note' && <Viewer key={selected.id} item={selected} onClose={() => setSelected(null)} onDeleted={() => {
      setBatches(previous => previous.map(batch => batch.filter(item => item.kind === 'note' || item.id !== selected.id)))
      setSelected(null)
      setNotice('Memory deleted. Your local original is unchanged.')
    }} />}
  </main>
}
