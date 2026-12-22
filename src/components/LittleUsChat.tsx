import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { ApiError, api, apiNoContent, sendJson } from '../api'
import {
  chatTypeLabel, PROFILE_LIMIT, type ChatHistory, type ChatMotion, type ChatProfile, type ChatSpeaker,
  type ChatSummary, type CurrentChat, type SavedChat,
} from '../../shared/little-us-chat'
import { loopMotion, playThread } from '../little-us-thread'

export interface StageControl {
  /** Resolves false when the motion could not start, such as with reduced motion. */
  play(motion: ChatMotion): Promise<boolean>
  rest(): void
}

type Loadable<T> = { phase: 'loading' } | { phase: 'ready'; value: T } | { phase: 'error'; message: string }
type Current =
  | { phase: 'idle' }
  | { phase: 'loading'; waiting: boolean }
  | { phase: 'ready'; chat: CurrentChat }
  | { phase: 'error'; message: string }
  | { phase: 'deleted' }
interface History { items: ChatSummary[]; nextCursor: string | null; phase: 'loading' | 'ready' | 'error'; message?: string }

const speakerName: Record<ChatSpeaker, string> = { ash: 'Ash', 'mr-nair': 'Mr. Nair' }
const RETRY_MS = 5000
const MAX_RETRIES = 12
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const describe = (failure: unknown, fallback: string) => failure instanceof Error && failure.message ? failure.message : fallback
const isAbort = (failure: unknown) => failure instanceof DOMException && failure.name === 'AbortError'
const chatPath = (id: string) => `/api/little-us/chats/${encodeURIComponent(id)}`

function formatWhen(time: number) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(time)
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const done = () => {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = window.setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

async function requestChat(force: boolean, signal: AbortSignal, onWaiting: () => void): Promise<CurrentChat> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await api<CurrentChat>('/api/little-us/chat', { ...sendJson('POST', force ? { force: true } : {}), signal })
    } catch (failure) {
      // Another phone is already writing this chat; wait for it instead of paying for a second one.
      if (!(failure instanceof ApiError) || failure.status !== 409 || attempt >= MAX_RETRIES) throw failure
      onWaiting()
      await sleep(RETRY_MS, signal)
      signal.throwIfAborted()
    }
  }
}

function ChatThread({ chat, shown, typing, follow = false }: {
  chat: SavedChat; shown: number; typing: ChatSpeaker | null; follow?: boolean
}) {
  const list = useRef<HTMLOListElement>(null)

  useEffect(() => {
    if (!follow) return
    list.current?.lastElementChild?.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' })
  }, [follow, shown, typing])

  return <article className="chat-thread" aria-label={`${chatTypeLabel(chat.type)} chat`}>
    <ol className="chat-messages" ref={list} aria-live="polite">
      {chat.messages.slice(0, shown).map((entry, index) =>
        <li key={index} className={`chat-bubble from-${entry.speaker}`}>
          <span className="chat-speaker">{speakerName[entry.speaker]}</span>
          {entry.text}
        </li>)}
      {typing && <li className={`chat-typing from-${typing}`}>
        <span className="sr-only">{speakerName[typing]} is typing</span>
        <i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" />
      </li>}
    </ol>
  </article>
}

function DeleteChat({ onDelete }: { onDelete(): Promise<void> }) {
  const [state, setState] = useState<'idle' | 'confirm' | 'deleting'>('idle')
  const [error, setError] = useState('')

  if (state === 'idle') {
    return <button className="text-button" type="button" onClick={() => setState('confirm')}>Delete</button>
  }
  async function confirm() {
    setState('deleting')
    setError('')
    try {
      await onDelete()
    } catch (failure) {
      setError(describe(failure, 'This chat could not be deleted. Please try again.'))
      setState('confirm')
    }
  }
  return <span className="chat-delete-confirm" role="group" aria-label="Confirm delete">
    <span>Delete for good?</span>
    <button className="text-button chat-danger" type="button" disabled={state === 'deleting'} onClick={confirm}>
      {state === 'deleting' ? 'Deleting…' : 'Yes, delete'}
    </button>
    <button className="text-button" type="button" disabled={state === 'deleting'} onClick={() => setState('idle')}>Cancel</button>
    {error && <span className="chat-inline-error" role="alert">{error}</span>}
  </span>
}

function ProfileForm({ profile, intro, onSaved }: { profile: ChatProfile; intro?: string; onSaved(profile: ChatProfile): void }) {
  const [text, setText] = useState(profile.text)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const length = [...text.trim()].length

  async function submit(event: FormEvent) {
    event.preventDefault()
    setSaving(true)
    setError('')
    setSaved(false)
    try {
      const result = await api<ChatProfile>('/api/little-us/profile', sendJson('PUT', { text }))
      setText(result.text)
      setSaved(true)
      onSaved(result)
    } catch (failure) {
      setError(describe(failure, 'The profile could not be saved. Please try again.'))
    } finally {
      setSaving(false)
    }
  }

  return <form className="chat-profile" onSubmit={submit}>
    {intro && <p className="chat-profile-intro">{intro}</p>}
    <label htmlFor="little-us-profile">About you two</label>
    <p className="chat-hint">
      Nicknames, inside jokes, habits, favourite food. This text and one-line summaries of past chats are sent to
      OpenAI to write each chat.
    </p>
    <textarea id="little-us-profile" rows={6} value={text} onChange={event => {
      setText(event.target.value)
      setSaved(false)
    }} />
    <div className="chat-profile-footer">
      <span className={length > PROFILE_LIMIT ? 'chat-count over' : 'chat-count'}>{length}/{PROFILE_LIMIT}</span>
      <button className="primary-button" type="submit" disabled={saving || !length || length > PROFILE_LIMIT}>
        {saving ? 'Saving…' : 'Save'}
      </button>
    </div>
    {error && <div className="error-message" role="alert">{error}</div>}
    {saved && <p className="chat-hint" role="status">Saved. The next new chat will use it.</p>}
  </form>
}

export function LittleUsChat({ stage, onMessage }: { stage: StageControl; onMessage(speaker: ChatSpeaker): void }) {
  const [profile, setProfile] = useState<Loadable<ChatProfile>>({ phase: 'loading' })
  const [profileAttempt, setProfileAttempt] = useState(0)
  const [current, setCurrent] = useState<Current>({ phase: 'idle' })
  const [shown, setShown] = useState(0)
  const [typing, setTyping] = useState<ChatSpeaker | null>(null)
  const [live, setLive] = useState(false)
  const [history, setHistory] = useState<History>({ items: [], nextCursor: null, phase: 'loading' })
  const [historyAttempt, setHistoryAttempt] = useState(0)
  const [open, setOpen] = useState<Loadable<SavedChat> | null>(null)
  const run = useRef<AbortController | null>(null)

  const stopPlayback = useCallback(() => {
    run.current?.abort()
    run.current = null
    setTyping(null)
    setLive(false)
    stage.rest()
  }, [stage])

  const loadChat = useCallback(async (force: boolean) => {
    stopPlayback()
    const controller = new AbortController()
    run.current = controller
    const { signal } = controller
    setCurrent({ phase: 'loading', waiting: false })
    let chat: CurrentChat
    try {
      chat = await requestChat(force, signal, () => setCurrent({ phase: 'loading', waiting: true }))
    } catch (failure) {
      if (!signal.aborted) setCurrent({ phase: 'error', message: describe(failure, 'The chat could not be loaded. Please try again.') })
      return
    }
    if (signal.aborted) return
    setCurrent({ phase: 'ready', chat })
    if (chat.fresh) {
      setHistory(value => ({ ...value, items: [chat, ...value.items.filter(item => item.id !== chat.id)] }))
    }
    const last = chat.messages.at(-1)
    if (!chat.fresh || reducedMotion()) {
      setShown(chat.messages.length)
    } else {
      setShown(0)
      setLive(true)
      await playThread(chat.messages, {
        signal,
        wait: ms => sleep(ms, signal),
        play: async motion => { await stage.play(motion) },
        onTyping: setTyping,
        onShow: count => {
          setShown(count)
          onMessage(chat.messages[count - 1].speaker)
        },
      })
      if (signal.aborted) return
      setLive(false)
    }
    if (last) await loopMotion(last.motion, { signal, play: motion => stage.play(motion) })
  }, [stopPlayback, stage, onMessage])

  useEffect(() => {
    const controller = new AbortController()
    api<ChatProfile>('/api/little-us/profile', { signal: controller.signal }).then(value => {
      setProfile({ phase: 'ready', value })
      if (value.text) void loadChat(false)
    }).catch(failure => {
      if (!isAbort(failure)) setProfile({ phase: 'error', message: describe(failure, 'Little Us could not be loaded.') })
    })
    return () => controller.abort()
  }, [profileAttempt, loadChat])

  useEffect(() => {
    const controller = new AbortController()
    api<ChatHistory>('/api/little-us/chats', { signal: controller.signal }).then(page => {
      setHistory({ items: page.items, nextCursor: page.nextCursor, phase: 'ready' })
    }).catch(failure => {
      if (!isAbort(failure)) setHistory(value => ({ ...value, phase: 'error', message: describe(failure, 'Past chats could not be loaded.') }))
    })
    return () => controller.abort()
  }, [historyAttempt])

  useEffect(() => () => run.current?.abort(), [])

  function retryHistory() {
    setHistory(value => ({ ...value, phase: 'loading' }))
    setHistoryAttempt(value => value + 1)
  }

  async function loadMore() {
    if (!history.nextCursor) return
    setHistory(value => ({ ...value, phase: 'loading' }))
    try {
      const page = await api<ChatHistory>(`/api/little-us/chats?cursor=${encodeURIComponent(history.nextCursor)}`)
      setHistory(value => ({
        items: [...value.items, ...page.items.filter(item => !value.items.some(known => known.id === item.id))],
        nextCursor: page.nextCursor, phase: 'ready',
      }))
    } catch (failure) {
      setHistory(value => ({ ...value, phase: 'error', message: describe(failure, 'More chats could not be loaded.') }))
    }
  }

  async function openChat(id: string) {
    if (current.phase === 'ready' && run.current) {
      stopPlayback()
      setShown(current.chat.messages.length)
    }
    setOpen({ phase: 'loading' })
    try {
      setOpen({ phase: 'ready', value: await api<SavedChat>(chatPath(id)) })
    } catch (failure) {
      setOpen({ phase: 'error', message: describe(failure, 'This chat could not be opened.') })
    }
  }

  async function deleteChat(id: string) {
    await apiNoContent(chatPath(id), { method: 'DELETE' })
    setHistory(value => ({ ...value, items: value.items.filter(item => item.id !== id) }))
    if (current.phase === 'ready' && current.chat.id === id) {
      stopPlayback()
      setCurrent({ phase: 'deleted' })
    }
    setOpen(value => value?.phase === 'ready' && value.value.id === id ? null : value)
  }

  if (profile.phase === 'loading') return <p className="wall-state" role="status">Opening the chat…</p>
  if (profile.phase === 'error') {
    return <div className="error-message" role="alert">
      {profile.message} <button className="text-button" type="button" onClick={() => {
        setProfile({ phase: 'loading' })
        setProfileAttempt(value => value + 1)
      }}>Try again</button>
    </div>
  }

  const profileValue = profile.value
  const saveProfile = (value: ChatProfile) => {
    const first = !profileValue.text
    setProfile({ phase: 'ready', value })
    if (first) void loadChat(false)
  }
  if (!profileValue.text) {
    return <section className="chat-panel">
      <ProfileForm profile={profileValue} onSaved={saveProfile}
        intro="Before their first chat, tell Ash and Mr. Nair a little about you two." />
    </section>
  }

  const devButton = profileValue.devRegenerate && !open && <button className="text-button chat-dev" type="button"
    disabled={current.phase === 'loading'} onClick={() => void loadChat(true)}>New chat (dev)</button>

  return <>
    <section className="chat-panel" aria-label="Chat">
      {open ? <>
        <button className="text-button chat-back" type="button" onClick={() => setOpen(null)}>← Back to the latest chat</button>
        {open.phase === 'loading' && <p className="chat-state" role="status">Opening the chat…</p>}
        {open.phase === 'error' && <div className="error-message" role="alert">{open.message}</div>}
        {open.phase === 'ready' && <ChatThread chat={open.value} shown={open.value.messages.length} typing={null} />}
      </> : <>
        {current.phase === 'loading' && <p className="chat-state" role="status">
          {current.waiting ? 'Ash and Mr. Nair are already typing on the other phone. Waiting for them…' : 'Ash and Mr. Nair are picking up their phones…'}
        </p>}
        {current.phase === 'error' && <div className="error-message" role="alert">
          {current.message} <button className="text-button" type="button" onClick={() => void loadChat(false)}>Try again</button>
        </div>}
        {current.phase === 'deleted' && <div className="chat-state">
          <p>Chat deleted.</p>
          <button className="primary-button" type="button" onClick={() => void loadChat(false)}>Start a new chat</button>
        </div>}
        {current.phase === 'ready' && <ChatThread chat={current.chat} shown={shown} typing={typing} follow={live} />}
        {current.phase !== 'loading' && devButton}
      </>}
    </section>

    <section className="chat-history" aria-labelledby="past-chats">
      <h2 id="past-chats">Past chats</h2>
      {history.items.length > 0 && <ul>
        {history.items.map(item => <li key={item.id}>
          <button type="button" onClick={() => void openChat(item.id)}
            aria-current={open?.phase === 'ready' && open.value.id === item.id ? 'true' : undefined}>
            <span className="chat-history-meta"><strong>{chatTypeLabel(item.type)}</strong> · {formatWhen(item.createdAt)}</span>
            <span className="chat-history-summary">{item.summary}</span>
          </button>
          <DeleteChat onDelete={() => deleteChat(item.id)} />
        </li>)}
      </ul>}
      {history.phase === 'ready' && !history.items.length && <p className="chat-hint">Saved chats will appear here.</p>}
      {history.phase === 'loading' && <p className="chat-hint" role="status">Loading chats…</p>}
      {history.phase === 'error' && <div className="error-message" role="alert">
        {history.message} <button className="text-button" type="button" onClick={() => history.items.length
          ? void loadMore() : retryHistory()}>Try again</button>
      </div>}
      {history.phase === 'ready' && history.nextCursor && <button className="secondary-button" type="button"
        onClick={() => void loadMore()}>Show older chats</button>}
    </section>

    <details className="chat-secondary">
      <summary>About you two</summary>
      <ProfileForm profile={profileValue} onSaved={saveProfile} />
    </details>
  </>
}
