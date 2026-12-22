import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { NOTE_LIMIT, countNoteCharacters, type NoteItem } from '../../shared/media'
import { api, sendJson } from '../api'

export function NoteViewer({ note, onClose, onUpdated, onDeleted }: {
  note: NoteItem
  onClose(): void
  onUpdated(note: NoteItem): void
  onDeleted(): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(note.text)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const count = countNoteCharacters(draft)

  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!draft.trim() || count > NOTE_LIMIT || busy) return
    setBusy(true)
    setError('')
    try {
      const updated = await api<NoteItem>(`/api/notes/${note.id}`, {
        ...sendJson('PATCH', { text: draft }),
        method: 'PATCH',
      })
      setDraft(updated.text)
      setEditing(false)
      onUpdated(updated)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Your note could not be updated. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (!window.confirm('Let this little note go? It will disappear from your wall.')) return
    setBusy(true)
    setError('')
    try {
      await api(`/api/notes/${note.id}`, { method: 'DELETE' })
      onDeleted()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Your note could not be deleted. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return <dialog ref={dialog} className="note-dialog" aria-labelledby="note-dialog-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
    <header className="note-dialog-heading">
      <h2 id="note-dialog-title">{editing ? 'Edit your note' : 'A little note for us'}</h2>
      <button className="icon-button" onClick={onClose} disabled={busy} aria-label="Close note">×</button>
    </header>
    {editing ? <form onSubmit={save}>
      <label htmlFor="edit-note-text">Your note</label>
      <textarea id="edit-note-text" rows={5} value={draft} onChange={event => setDraft(event.target.value)}
        aria-describedby="edit-note-character-count" disabled={busy} />
      <p className="fine-print note-character-count" id="edit-note-character-count">{count} / {NOTE_LIMIT}</p>
      {count > NOTE_LIMIT && <p className="fine-print">A little shorter, please.</p>}
      <div className="actions">
        <button className="primary-button" type="submit"
          disabled={busy || !draft.trim() || count > NOTE_LIMIT}>
          {busy ? 'Saving...' : 'Save changes'}
        </button>
        <button className="text-button" type="button" onClick={() => {
          setDraft(note.text)
          setEditing(false)
          setError('')
        }} disabled={busy}>Cancel</button>
      </div>
    </form> : <>
      <p className="note-full-text">{note.text}</p>
      <div className="note-dialog-actions">
        <button className="secondary-button" onClick={() => { setEditing(true); setError('') }} disabled={busy}>Edit note</button>
        <button className="text-button viewer-delete" onClick={remove} disabled={busy}>
          {busy ? 'Working...' : 'Delete note'}
        </button>
      </div>
    </>}
    {error && <p className="error-message" role="alert">{error}</p>}
  </dialog>
}
