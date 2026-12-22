import { useState, type FormEvent } from 'react'
import { NOTE_LIMIT, countNoteCharacters, type NoteItem } from '../../shared/media'
import { api, sendJson } from '../api'

export function NoteComposer({ onSaved, onBack }: {
  onSaved(note: NoteItem): void
  onBack(): void
}) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const count = countNoteCharacters(text)

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!text.trim() || count > NOTE_LIMIT || busy) return
    setBusy(true)
    setError('')
    try {
      const note = await api<NoteItem>('/api/notes', sendJson('POST', { text }))
      onSaved(note)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Your note could not be saved. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return <section className="upload-panel note-composer" aria-label="Write a little note">
    <div className="section-title"><h2>Write a little note</h2></div>
    <form onSubmit={save}>
      <label htmlFor="note-text">A note for our wall</label>
      <textarea id="note-text" rows={5} value={text} onChange={event => setText(event.target.value)}
        aria-describedby="note-character-count" disabled={busy} />
      <p className="fine-print note-character-count" id="note-character-count">
        {count} / {NOTE_LIMIT}
      </p>
      {count > NOTE_LIMIT && <p className="fine-print">A little shorter, please.</p>}
      <div className="actions">
        <button className="primary-button" type="submit"
          disabled={busy || !text.trim() || count > NOTE_LIMIT}>
          {busy ? 'Saving your note...' : 'Save to our wall'}
        </button>
        <button className="text-button" type="button" onClick={onBack} disabled={busy}>Back to photos</button>
      </div>
    </form>
    {error && <p className="error-message" role="alert">{error}</p>}
  </section>
}
