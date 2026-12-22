import { useCallback, useEffect, useMemo, useRef, useState, type MouseEventHandler } from 'react'
import { fetchLittleUsArtwork } from '../api'
import { createInteractionSounds } from '../interaction-sounds'
import { pickNextClip } from '../little-us-random'
import { CHAT_MOTIONS, type ChatSpeaker } from '../../shared/little-us-chat'
import { LittleUsChat, type StageControl } from './LittleUsChat'
import './LittleUs.css'
import './little-us-motion.css'

export const littleUsPath = '/little-us'

const clips = CHAT_MOTIONS

type Clip = typeof clips[number]
type LinkHandler = MouseEventHandler<HTMLAnchorElement>
type Artwork = { phase: 'loading' } | { phase: 'ready'; svg: string } | { phase: 'error'; message: string }

export function LittleUsEntrance({ onNavigate }: { onNavigate: LinkHandler }) {
  const [art, setArt] = useState('')
  const stage = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const controller = new AbortController()
    fetchLittleUsArtwork(controller.signal).then(svg => {
      if (!controller.signal.aborted) setArt(svg)
    }).catch(failure => {
      if (!controller.signal.aborted) console.error('Little Us artwork could not be loaded.', failure)
    })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const scene = stage.current
    if (!scene || !art) return
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
    let active = true
    let run = 0
    let previous: Clip | null = null

    function playNext() {
      if (!active || reducedMotion.matches) return
      const currentRun = ++run
      const choice = pickNextClip(clips, previous)
      if (!choice) return
      previous = choice
      scene!.removeAttribute('data-motion')
      scene!.getBoundingClientRect()
      scene!.dataset.motion = choice
      const animations = scene!.getAnimations({ subtree: true })
      if (!animations.length) {
        console.error('Little Us animation could not start.')
        return
      }
      void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
        if (active && currentRun === run && !reducedMotion.matches) playNext()
      })
    }

    function updateMotionPreference() {
      run++
      scene!.removeAttribute('data-motion')
      if (!reducedMotion.matches) playNext()
    }

    reducedMotion.addEventListener('change', updateMotionPreference)
    playNext()
    return () => {
      active = false
      run++
      reducedMotion.removeEventListener('change', updateMotionPreference)
      scene!.removeAttribute('data-motion')
    }
  }, [art])

  return <a className="little-us-entrance" href={littleUsPath} onClick={onNavigate}>
    <span className="little-us-entrance-copy">See what Ash &amp; Mr.&nbsp;Nair are up to</span>
    <span className="little-us-entrance-arrow" aria-hidden="true">
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4"
        strokeLinecap="round" strokeLinejoin="round"><path d="M3 8h10M9 4l4 4-4 4" /></svg>
    </span>
    <div className="little-us-stage little-us-entrance-art" ref={stage} aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: art }} />
  </a>
}

function startMotion(scene: HTMLElement, motion: string): Animation[] {
  scene.removeAttribute('data-motion')
  scene.removeAttribute('data-paused')
  // Let the browser apply the resting pose before replaying the same clip.
  scene.getBoundingClientRect()
  scene.dataset.motion = motion
  return scene.getAnimations({ subtree: true })
}

export function LittleUs({ onNavigate, onLogout, loggingOut }: {
  onNavigate: LinkHandler; onLogout(): void; loggingOut: boolean
}) {
  const [art, setArt] = useState<Artwork>({ phase: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const stage = useRef<HTMLDivElement>(null)

  const [sounds] = useState(createInteractionSounds)
  const [soundEnabled, setSoundEnabled] = useState(sounds.enabled)
  const [soundNotice, setSoundNotice] = useState('')

  useEffect(() => sounds.stop, [sounds])

  const chime = useCallback((speaker: ChatSpeaker) => {
    void sounds.play(speaker === 'ash' ? 'sent' : 'received').catch(failure => {
      console.warn('Could not play a chat sound.', failure)
      setSoundNotice('Chat sounds are unavailable right now. Try toggling sound off and back on.')
    })
  }, [sounds])

  function toggleSound() {
    const enabled = !soundEnabled
    const saved = sounds.setEnabled(enabled)
    setSoundEnabled(enabled)
    setSoundNotice(saved ? '' : 'This browser could not save your sound setting. It applies until you leave this page.')
    if (enabled) chime('mr-nair')
  }

  useEffect(() => {
    const controller = new AbortController()
    fetchLittleUsArtwork(controller.signal).then(svg => {
      if (!controller.signal.aborted) setArt({ phase: 'ready', svg })
    }).catch(failure => {
      if (!controller.signal.aborted) setArt({ phase: 'error',
        message: failure instanceof Error ? failure.message : 'The Little Us artwork could not be loaded.' })
    })
    return () => controller.abort()
  }, [attempt])

  const control = useMemo<StageControl>(() => ({
    async play(motion) {
      const scene = stage.current
      if (!scene || matchMedia('(prefers-reduced-motion: reduce)').matches) return false
      const animations = startMotion(scene, motion)
      if (!animations.length) {
        console.error('Little Us animation could not start.')
        return false
      }
      await Promise.allSettled(animations.map(animation => animation.finished))
      return true
    },
    rest() {
      stage.current?.removeAttribute('data-motion')
      stage.current?.removeAttribute('data-paused')
    },
  }), [])

  return <main className="little-us-page">
    <nav className="little-us-nav" aria-label="Little Us navigation">
      <a href="/" className="text-button" onClick={onNavigate}>Back to the wall</a>
      <button className="icon-button little-us-sound" type="button" onClick={toggleSound}
        aria-label="Chat sounds" aria-pressed={soundEnabled}
        title={soundEnabled ? 'Mute chat sounds' : 'Enable chat sounds'}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M11 5 6 9H3v6h3l5 4z" />
          {soundEnabled ? <path d="M15 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12" /> : <path d="m16 9 5 6m0-6-5 6" />}
        </svg>
      </button>
      <button className="text-button" onClick={onLogout} disabled={loggingOut}>{loggingOut ? 'Logging out...' : 'Log out'}</button>
    </nav>
    {soundNotice && <p className="fine-print little-us-sound-notice" role="status">{soundNotice}</p>}
    <h1 className="sr-only">Ash &amp; Mr. Nair</h1>
    <div className="little-us-layout">
      <figure className="little-us-figure">
        {art.phase === 'loading' && <p className="little-us-art-state" role="status">Loading the characters...</p>}
        {art.phase === 'error' && <div className="error-message" role="alert">
          {art.message} <button className="text-button" onClick={() => {
            setArt({ phase: 'loading' })
            setAttempt(value => value + 1)
          }}>Try again</button>
        </div>}
        {/* Only the checked-in SVG from the private artwork route is mounted here. */}
        {art.phase === 'ready' && <div className="little-us-stage" ref={stage} dangerouslySetInnerHTML={{ __html: art.svg }} />}
      </figure>
      <div className="little-us-column">
        <LittleUsChat stage={control} onMessage={chime} />
      </div>
    </div>
  </main>
}
