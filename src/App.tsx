import { useEffect, useState, type FormEvent, type MouseEvent } from 'react'
import { api, ApiError, sendJson } from './api'
import { forgetPushOnThisDevice } from './push'
import { Brand } from './components/Brand'
import { LittleUs, littleUsPath } from './components/LittleUs'
import { Wall } from './components/Wall'
import './App.css'

function PasswordField({ password, onChange, disabled }: {
  password: string; onChange(password: string): void; disabled: boolean
}) {
  const [hint, setHint] = useState<string | null>(null)
  const [hintUnavailable, setHintUnavailable] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    api<{ hint: string | null }>('/api/login-hint', { signal: controller.signal }).then(({ hint }) => {
      if (!controller.signal.aborted) setHint(hint)
    }).catch(() => {
      if (!controller.signal.aborted) setHintUnavailable(true)
    })
    return () => controller.abort()
  }, [])

  const prompt = hint ?? 'Shared password'
  return <>
    <label className="sr-only" htmlFor="password">{prompt}</label>
    <input id="password" type="password" autoComplete="current-password" required maxLength={256} value={password}
      onChange={event => onChange(event.target.value)} placeholder={prompt} disabled={disabled} />
    {hintUnavailable && <p className="fine-print" role="status">The password hint couldn't load. You can still unlock your space.</p>}
  </>
}

export default function App() {
  const [phase, setPhase] = useState<'loading' | 'locked' | 'ready' | 'problem'>('loading')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [path, setPath] = useState(() => location.pathname)

  useEffect(() => {
    const updatePath = () => setPath(location.pathname)
    window.addEventListener('popstate', updatePath)
    return () => window.removeEventListener('popstate', updatePath)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    api('/api/session', { signal: controller.signal }).then(() => setPhase('ready')).catch(failure => {
      if (controller.signal.aborted) return
      if (failure instanceof ApiError && failure.status === 401) setPhase('locked')
      else { setPhase('problem'); setError(failure instanceof Error ? failure.message : 'Could not reach your space. Please retry.') }
    })
    return () => controller.abort()
  }, [attempt])

  useEffect(() => {
    const expired = () => {
      setPhase('locked')
      setPassword('')
      setError('Your session expired. Unlock your space again to continue.')
    }
    window.addEventListener('session-expired', expired)
    return () => window.removeEventListener('session-expired', expired)
  }, [])

  useEffect(() => {
    if (phase !== 'ready') return
    const controller = new AbortController()
    const check = () => {
      if (document.visibilityState !== 'visible') return
      api('/api/session', { signal: controller.signal }).catch(failure => {
        if (controller.signal.aborted) return
        if (failure instanceof ApiError && failure.status === 401) window.dispatchEvent(new Event('session-expired'))
        else setError(failure instanceof Error ? failure.message : 'Your session could not be checked. Check your connection.')
      })
    }
    const timer = setInterval(check, 5 * 60 * 1000)
    document.addEventListener('visibilitychange', check)
    return () => { controller.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', check) }
  }, [phase])

  async function unlock(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api('/api/login', sendJson('POST', { password }))
      setPassword('')
      setPhase('ready')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not unlock your space. Please retry.')
    } finally { setBusy(false) }
  }

  async function logout() {
    setBusy(true)
    setError('')
    try {
      await forgetPushOnThisDevice().catch(failure => console.warn('Could not turn off notifications on this device.', failure))
      await api('/api/logout', { method: 'POST' })
      setPhase('locked')
      setPassword('')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not log out. Please retry.')
    } finally { setBusy(false) }
  }

  function navigate(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    const destination = event.currentTarget.pathname
    history.pushState(null, '', destination)
    setPath(destination)
    window.scrollTo(0, 0)
  }

  return <div className="app-shell">
    {phase === 'ready' ? <>
      {error && <div className="global-error error-message" role="alert">{error}<button className="text-button" onClick={() => setError('')}>Dismiss</button></div>}
      {path === littleUsPath || path === `${littleUsPath}/`
        ? <LittleUs onNavigate={navigate} onLogout={logout} loggingOut={busy} />
        : <Wall onNavigate={navigate} onLogout={logout} loggingOut={busy} />}
    </> : <main className="login-layout">
      <Brand />
      {phase === 'loading' ? <p className="wall-state" role="status">Loading...</p>
        : phase === 'problem' ? <div className="login-card">
          <p className="error-message" role="alert">{error}</p>
          <button className="primary-button" onClick={() => { setError(''); setPhase('loading'); setAttempt(value => value + 1) }}>Try again</button>
        </div> : <form className="login-card" onSubmit={unlock}>
          <PasswordField password={password} onChange={setPassword} disabled={busy} />
          <button className="primary-button" type="submit" disabled={busy || !password}>{busy ? 'Unlocking...' : 'Unlock'}</button>
          {error && <p className="error-message" role="alert">{error}</p>}
        </form>}
    </main>}
  </div>
}
