import { useEffect, useState, type FormEvent } from 'react'
import { api, ApiError, sendJson } from './api'
import { Brand, Heart } from './components/Brand'
import { Wall } from './components/Wall'
import './App.css'

export default function App() {
  const [phase, setPhase] = useState<'loading' | 'locked' | 'ready' | 'problem'>('loading')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)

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
      await api('/api/logout', { method: 'POST' })
      setPhase('locked')
      setPassword('')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not log out. Please retry.')
    } finally { setBusy(false) }
  }

  return <div className="app-shell">
    <header className="site-header"><Brand />
      {phase === 'ready'
        ? <div className="header-actions"><span className="together-badge"><span className="two-dots" aria-hidden="true" /> Our shared space</span><button className="text-button logout" onClick={logout} disabled={busy}>{busy ? 'Locking...' : 'Log out'}</button></div>
        : <span className="header-note">A space for just us two.</span>}
    </header>
    {phase === 'ready' ? <>
      {error && <div className="global-error error-message" role="alert">{error}<button className="text-button" onClick={() => setError('')}>Dismiss</button></div>}
      <Wall />
    </> : phase === 'loading' ? <main className="wall-state" role="status">Opening our little world...</main>
      : phase === 'problem' ? <main className="login-layout"><section className="login-card"><Heart className="login-heart" /><h1>A little pause.</h1><p className="error-message" role="alert">{error}</p><button className="primary-button" onClick={() => { setError(''); setPhase('loading'); setAttempt(value => value + 1) }}>Try again</button></section></main>
        : <main className="login-layout"><div className="login-story"><p className="eyebrow">SOME THINGS ARE JUST OURS</p><h1>Our moments.<br />Our little<br />{' '}<em>corner of the world.</em></h1><p>A home for the memories we make together.<br />No feeds. No followers. Just us.</p><span className="story-line" /><p className="fine-print">Photos, tiny films, and the everyday in between.</p></div>
          <section className="login-card"><span className="login-heart-wrap"><Heart className="login-heart" /></span><p className="eyebrow">WELCOME HOME</p><h2>Come on in.</h2><p>Our memories are waiting on the other side.</p>
            <form onSubmit={unlock}><label className="field-label" htmlFor="password">Our shared password</label><input id="password" type="password" autoComplete="current-password" required maxLength={256} value={password} onChange={event => setPassword(event.target.value)} placeholder="Just between us" disabled={busy} />
              {error && <p className="error-message" role="alert">{error}</p>}
              <button className="primary-button" type="submit" disabled={busy || !password}>{busy ? 'Unlocking...' : 'Unlock our space'}<span aria-hidden="true">+</span></button>
            </form><p className="fine-print login-note">One shared password. No usernames.<br />This device stays signed in for up to 30 days.</p>
          </section></main>}
  </div>
}
