import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { MediaItem } from '../../shared/media'

export function MemoryGallery({ items, suspended, onOpen }: {
  items: MediaItem[]
  suspended: boolean
  onOpen(item: MediaItem): void
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const copy = useRef<HTMLDivElement>(null)
  const [overflowing, setOverflowing] = useState(false)
  const [reducedMotion, setReducedMotion] = useState(false)
  const [paused, setPaused] = useState(false)
  const [focused, setFocused] = useState(false)
  const loops = overflowing && !reducedMotion

  useEffect(() => {
    const region = viewport.current!
    const original = grid.current!
    const measure = () => setOverflowing(original.offsetWidth > region.clientWidth)
    const observer = new ResizeObserver(measure)
    observer.observe(region)
    observer.observe(original)
    measure()
    const preference = matchMedia('(prefers-reduced-motion: reduce)')
    const updatePreference = () => setReducedMotion(preference.matches)
    updatePreference()
    preference.addEventListener('change', updatePreference)
    return () => {
      observer.disconnect()
      preference.removeEventListener('change', updatePreference)
    }
  }, [])

  useEffect(() => {
    const region = viewport.current
    const repeated = copy.current
    if (!loops || paused || suspended || focused || !region || !repeated) return

    let frame = 0
    let previousTime: number | undefined
    let position = region.scrollLeft
    let written = position
    function advance(time: number) {
      if (!region || !repeated) return
      const period = repeated.offsetLeft
      if (period > 0) {
        if (region.scrollLeft !== written) position = region.scrollLeft
        // Keep fractional travel even when the browser rounds scrollLeft to pixels.
        position = (position + Math.min(time - (previousTime ?? time), 50) * .028) % period
        region.scrollLeft = position
        written = region.scrollLeft
      }
      previousTime = time
      frame = requestAnimationFrame(advance)
    }
    frame = requestAnimationFrame(advance)
    return () => cancelAnimationFrame(frame)
  }, [loops, paused, suspended, focused])

  const columns = Math.ceil(items.length * 2 / 3)
  const style = { '--gallery-columns': columns } as CSSProperties
  const tiles = (duplicate: boolean) => items.map(item => <article className="memory-card" key={item.id}>
    <button className="memory-image" tabIndex={duplicate ? -1 : undefined} onClick={() => onOpen(item)} aria-label={`Open ${item.kind}: ${item.caption || item.filename}`}>
      <img src={item.previewUrl} alt="" loading="lazy" decoding="async" onError={event => {
        event.currentTarget.closest('button')?.classList.add('preview-unavailable')
      }} onLoad={event => event.currentTarget.closest('button')?.classList.remove('preview-unavailable')} />
      <span className="preview-error">Preview unavailable</span>
      {item.kind === 'video' && <span className="video-badge" aria-hidden="true">
        <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><path d="M3 1v10l8-5z" /></svg>
        {item.duration ? `${Math.floor(item.duration / 60)}:${String(Math.floor(item.duration % 60)).padStart(2, '0')}` : ''}
      </span>}
    </button>
  </article>)

  return <>
    <div className="gallery-viewport" ref={viewport} role="region" aria-label="Memories"
      tabIndex={overflowing ? 0 : undefined}
      onFocus={() => setFocused(true)}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) }}
      onKeyDown={event => {
        if (!overflowing || event.target !== event.currentTarget || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
        event.preventDefault()
        const region = event.currentTarget
        region.scrollLeft += region.clientWidth * (event.key === 'ArrowRight' ? .5 : -.5)
      }}
      onPointerDown={event => { if (loops && (event.pointerType === 'touch' || event.target === event.currentTarget)) setPaused(true) }}
      onWheel={event => { if (loops && (event.deltaX || event.shiftKey)) setPaused(true) }}>
      <div className="media-grid" ref={grid} style={style}>{tiles(false)}</div>
      {loops && <div className="media-grid" ref={copy} style={style} aria-hidden="true" onMouseDown={event => event.preventDefault()}>{tiles(true)}</div>}
    </div>
    {loops && <div className="gallery-controls">
      <button className="text-button" onClick={() => setPaused(value => !value)}>{paused ? 'Play gallery' : 'Pause gallery'}</button>
    </div>}
  </>
}
