import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { wallItemKey, type WallItem } from '../../shared/media'
import { galleryPages, galleryPageWindow, type GalleryPage, type GallerySize } from '../gallery-layout'
import { driftSecondsPerScreen, driftStep, type DriftState } from '../gallery-motion'
import { prefersReducedMotion } from '../viewer-zoom'

const resumeAfterMs = 3000
const revealStepMs = 60
const maxRevealDelayMs = 600
const spotlightGapMs = [250, 1400] as const
const spotlightForMs = 1300
const trackEndPadding = 12
// Drift moves the wall every frame; only re-render when it has moved noticeably.
const scrollQuantum = 16

function useReducedMotion() {
  const [reduced, setReduced] = useState(prefersReducedMotion)
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setReduced(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return reduced
}

export function MemoryGallery({ batches, moreComing, paused, onNearEnd, onOpen }: {
  batches: WallItem[][]
  moreComing: boolean
  paused: boolean
  onNearEnd?: () => void
  onOpen(item: WallItem): void
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const spotlightMix = useRef<SVGFECompositeElement>(null)
  const previewObserver = useRef<IntersectionObserver | null>(null)
  const revealStarted = useRef(new Set<string>())
  const revealQueue = useRef(0)
  const drift = useRef({ halted: true, moreComing: false })
  const reducedMotion = useReducedMotion()
  const [reveals, setReveals] = useState<ReadonlyMap<string, number | 'done'>>(new Map())
  const [size, setSize] = useState<GallerySize | null>(null)
  const [scrollLeft, setScrollLeft] = useState(0)
  const [focusedPage, setFocusedPage] = useState<number | null>(null)
  const pages = useMemo(() => {
    if (!size) return []
    // Lay out batches separately so appending a batch never repacks earlier pages.
    const result: GalleryPage[] = []
    for (const batch of batches) {
      const batchPages = galleryPages(batch, size)
      if (!batchPages) return undefined
      result.push(...batchPages)
    }
    return result
  }, [batches, size])
  // Pages fill the height, so their widths vary; place each one after the last.
  const spans = useMemo(() => {
    let left = trackEndPadding
    return (pages ?? []).map(page => {
      const span = { left, width: page.width }
      left += page.width + (size?.gap ?? 0)
      return span
    })
  }, [pages, size])
  const lastSpan = spans.at(-1)
  const trackWidth = lastSpan ? lastSpan.left + lastSpan.width + trackEndPadding : 0
  const overflowing = Boolean(size && trackWidth > size.width)

  useEffect(() => {
    drift.current = { halted: paused || reducedMotion || !overflowing, moreComing }
  })

  useLayoutEffect(() => {
    const region = viewport.current!
    const measure = () => {
      const width = region.clientWidth
      const height = region.clientHeight
      const gap = Number.parseFloat(getComputedStyle(region).columnGap)
      setSize(previous => width > gap && height > 0
        ? previous?.width === width && previous.height === height && previous.gap === gap ? previous : { width, height, gap }
        : null)
      setScrollLeft(Math.round(region.scrollLeft / scrollQuantum) * scrollQuantum)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(region)
    measure()
    const previews = new IntersectionObserver(entries => {
      const now = performance.now()
      const started: [string, number][] = []
      const visible = entries.filter(entry => entry.isIntersecting && entry.intersectionRatio >= .1)
        .sort((a, b) => a.boundingClientRect.left - b.boundingClientRect.left || a.boundingClientRect.top - b.boundingClientRect.top)
      for (const { target } of visible) {
        previews.unobserve(target)
        const id = target instanceof HTMLElement ? target.dataset.revealKey : undefined
        if (!target.isConnected || !id || revealStarted.current.has(id)) continue
        revealStarted.current.add(id)
        // Queue reveals so tiles arriving together still appear one after another.
        const delay = Math.min(Math.max(0, revealQueue.current - now), maxRevealDelayMs)
        revealQueue.current = now + delay + revealStepMs
        started.push([id, Math.round(delay)])
      }
      if (started.length) setReveals(previous => new Map([...previous, ...started]))
    }, { root: region, threshold: .1 })
    previewObserver.current = previews
    region.querySelectorAll<HTMLElement>('.memory-card[data-memory-kind="note"]')
      .forEach(card => previews.observe(card))
    return () => {
      observer.disconnect()
      previews.disconnect()
      previewObserver.current = null
    }
  }, [])

  useEffect(() => {
    const region = viewport.current!
    let idleUntil = performance.now() + resumeAfterMs
    let keyboardFocus = false
    let state: DriftState = { position: region.scrollLeft, direction: 1 }
    let written = region.scrollLeft
    let last = performance.now()
    let frame = 0
    const interact = () => { idleUntil = performance.now() + resumeAfterMs }
    const focusIn = (event: FocusEvent) => {
      keyboardFocus = event.target instanceof Element && event.target.matches(':focus-visible')
      interact()
    }
    const focusOut = (event: FocusEvent) => {
      if (!(event.relatedTarget instanceof Node && region.contains(event.relatedTarget))) keyboardFocus = false
    }
    const tick = (now: number) => {
      const elapsed = (now - last) / 1000
      last = now
      // Any scroll we did not make (touch momentum, scrollbar, keys) counts as interaction.
      if (Math.abs(region.scrollLeft - written) > 2) interact()
      if (drift.current.halted) idleUntil = Math.max(idleUntil, now + resumeAfterMs)
      if (keyboardFocus || now < idleUntil) {
        state = { position: region.scrollLeft, direction: state.direction }
      } else {
        state = driftStep(state, {
          maxScroll: region.scrollWidth - region.clientWidth,
          speed: region.clientWidth / driftSecondsPerScreen,
          moreComing: drift.current.moreComing,
          elapsed,
        })
        region.scrollLeft = state.position
      }
      written = region.scrollLeft
      frame = requestAnimationFrame(tick)
    }
    const passive = { passive: true }
    for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown'] as const) region.addEventListener(type, interact, passive)
    region.addEventListener('focusin', focusIn)
    region.addEventListener('focusout', focusOut)
    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown'] as const) region.removeEventListener(type, interact)
      region.removeEventListener('focusin', focusIn)
      region.removeEventListener('focusout', focusOut)
    }
  }, [])

  useEffect(() => {
    if (reducedMotion || paused) return
    const region = viewport.current!
    const mix = spotlightMix.current!
    let active: HTMLImageElement | null = null
    let previous: HTMLImageElement | null = null
    let frame = 0
    let timer = 0
    const schedule = () => {
      const [min, max] = spotlightGapMs
      timer = window.setTimeout(spotlight, min + Math.random() * (max - min))
    }
    const finish = () => {
      active?.style.removeProperty('filter')
      active = null
      schedule()
    }
    const spotlight = () => {
      if (document.hidden) return schedule()
      const bounds = region.getBoundingClientRect()
      const candidates = [...region.querySelectorAll<HTMLImageElement>(
        '.memory-card:not(.memory-pending) .memory-image:not(.preview-unavailable) > img',
      )].filter(image => {
        if (!image.complete || !image.naturalWidth) return false
        const rect = image.getBoundingClientRect()
        const centre = rect.left + rect.width / 2
        return image !== previous && centre > bounds.left && centre < bounds.right
      })
      const image = candidates[Math.floor(Math.random() * candidates.length)]
      if (!image) return schedule()
      active = previous = image
      const start = performance.now()
      const step = (now: number) => {
        const progress = Math.min(1, (now - start) / spotlightForMs)
        const colour = Math.min(1, Math.sin(Math.PI * progress) * 1.5)
        mix.setAttribute('k2', String(colour))
        mix.setAttribute('k3', String(1 - colour))
        if (progress < 1) frame = requestAnimationFrame(step)
        else finish()
      }
      // The spotlight filter starts identical to the tint, so swapping filters does not flash.
      mix.setAttribute('k2', '0')
      mix.setAttribute('k3', '1')
      image.style.setProperty('filter', 'url(#memory-spotlight)')
      frame = requestAnimationFrame(step)
    }
    schedule()
    return () => {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      active?.style.removeProperty('filter')
    }
  }, [reducedMotion, paused])

  const trackCard = useCallback((card: HTMLElement | null) => {
    if (card) {
      if (card.dataset.memoryKind === 'note') previewObserver.current?.observe(card)
      return () => previewObserver.current?.unobserve(card)
    }
  }, [])

  const revealWhenSeen = useCallback((image: HTMLImageElement, id: string) => {
    const card = image.closest('.memory-card')
    if (card && !revealStarted.current.has(id)) previewObserver.current?.observe(card)
  }, [])

  useEffect(() => {
    if (pages && size && trackWidth - scrollLeft - size.width <= size.width / 2) onNearEnd?.()
  }, [pages, size, trackWidth, scrollLeft, onNearEnd])

  function tile(item: WallItem) {
    const revealId = wallItemKey(item)
    const reveal = reveals.get(revealId)
    const motion = reducedMotion || reveal === 'done' ? '' : reveal === undefined ? ' memory-pending' : ' memory-entering'
    if (item.kind === 'note') {
      return <article className={`memory-card${motion}`} key={revealId} ref={trackCard}
        data-memory-id={item.id} data-memory-kind="note" data-reveal-key={revealId}
        style={{ '--reveal-delay': typeof reveal === 'number' ? `${reveal}ms` : undefined } as CSSProperties}
        onAnimationEnd={event => {
          if (event.target === event.currentTarget && event.animationName === 'memory-enter') {
            setReveals(previous => new Map(previous).set(revealId, 'done'))
          }
        }}>
        <button className="memory-image note-image" onClick={() => onOpen(item)} aria-label={`Read note: ${item.text}`}>
          <span className="note-excerpt">{item.text}</span>
        </button>
      </article>
    }
    return <article className={`memory-card${motion}`} key={revealId} ref={trackCard}
      data-memory-id={item.id} data-memory-kind="media" data-reveal-key={revealId}
      style={{
        '--reveal-delay': typeof reveal === 'number' ? `${reveal}ms` : undefined,
      } as CSSProperties}
      onAnimationEnd={event => {
        if (event.target === event.currentTarget && event.animationName === 'memory-enter') {
          setReveals(previous => new Map(previous).set(revealId, 'done'))
        }
      }}>
      <button className="memory-image" onClick={() => onOpen(item)} aria-label={`Open ${item.kind}: ${item.caption || item.filename}`}>
        <img src={item.previewUrl} alt="" loading="lazy" decoding="async" onError={event => {
          event.currentTarget.closest('button')?.classList.add('preview-unavailable')
          revealWhenSeen(event.currentTarget, revealId)
        }} onLoad={event => {
          event.currentTarget.closest('button')?.classList.remove('preview-unavailable')
          revealWhenSeen(event.currentTarget, revealId)
        }} />
        <span className="preview-error">Preview unavailable</span>
        {item.kind === 'video' && <span className="video-badge" aria-hidden="true">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><path d="M3 1v10l8-5z" /></svg>
          {item.duration ? `${Math.floor(item.duration / 60)}:${String(Math.floor(item.duration % 60)).padStart(2, '0')}` : ''}
        </span>}
      </button>
    </article>
  }

  const tiles = pages && size && galleryPageWindow(spans, size.width, scrollLeft, focusedPage).map(index => {
    const page = pages[index]
    return <div className="gallery-page" key={wallItemKey(page.rows[0].items[0])}
      style={{ left: spans[index].left, width: page.width }}
      onFocus={() => setFocusedPage(index)}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocusedPage(null) }}>
        {page.rows.map(row => <div className="gallery-row" key={wallItemKey(row.items[0])} style={{
          width: row.width,
          height: row.height,
          gridTemplateColumns: row.columns,
        }}>
          {row.items.map(tile)}
        </div>)}
    </div>
  })

  return <div className="gallery-viewport" ref={viewport} role="region" aria-label="Memories"
    aria-description={overflowing ? 'Use the left and right arrow keys to browse.' : undefined}
    tabIndex={overflowing ? 0 : undefined}
    onScroll={event => setScrollLeft(Math.round(event.currentTarget.scrollLeft / scrollQuantum) * scrollQuantum)}
    onKeyDown={event => {
      if (!overflowing || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
      event.preventDefault()
      const region = event.currentTarget
      region.scrollLeft += region.clientWidth * (event.key === 'ArrowRight' ? .5 : -.5)
    }}>
    <svg className="gallery-filter" width="0" height="0" aria-hidden="true" focusable="false">
      <defs>
        <filter id="memory-cherry-duotone" colorInterpolationFilters="sRGB">
          <feColorMatrix type="saturate" values="0" />
          <feComponentTransfer>
            <feFuncR type="table" tableValues="0.1882 1" />
            <feFuncG type="table" tableValues="0.0863 0.8902" />
            <feFuncB type="table" tableValues="0.1490 0.8431" />
          </feComponentTransfer>
        </filter>
        <filter id="memory-spotlight" colorInterpolationFilters="sRGB">
          <feColorMatrix in="SourceGraphic" type="saturate" values="0" />
          <feComponentTransfer result="tinted">
            <feFuncR type="table" tableValues="0.1882 1" />
            <feFuncG type="table" tableValues="0.0863 0.8902" />
            <feFuncB type="table" tableValues="0.1490 0.8431" />
          </feComponentTransfer>
          <feComposite ref={spotlightMix} in="SourceGraphic" in2="tinted" operator="arithmetic" k1="0" k2="0" k3="1" k4="0" />
        </filter>
      </defs>
    </svg>
    {pages ? <div className="gallery-pages" style={{ width: trackWidth }}>{tiles}</div>
      : <p className="error-message" role="alert">Could not arrange these memories. Try resizing the window or reloading the wall.</p>}
  </div>
}
