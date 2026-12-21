import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MediaItem } from '../../shared/media'
import { galleryPages, galleryPageWindow, type GallerySize } from '../gallery-layout'

export function MemoryGallery({ batches, onNearEnd, onOpen }: {
  batches: MediaItem[][]
  onNearEnd?: () => void
  onOpen(item: MediaItem): void
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const previewObserver = useRef<IntersectionObserver | null>(null)
  const seenPreviews = useRef(new Set<string>())
  const [size, setSize] = useState<GallerySize | null>(null)
  const [scrollLeft, setScrollLeft] = useState(0)
  const [focusedPage, setFocusedPage] = useState<number | null>(null)
  const pages = useMemo(() => {
    if (!size) return []
    // Lay out batches separately so appending a batch never repacks earlier pages.
    const result: NonNullable<ReturnType<typeof galleryPages>> = []
    for (const batch of batches) {
      const batchPages = galleryPages(batch, size)
      if (!batchPages) return undefined
      result.push(...batchPages)
    }
    return result
  }, [batches, size])
  const stride = size ? size.width + size.gap : 0
  const trackWidth = pages?.length && size ? pages.length * stride - size.gap : 0
  const overflowing = Boolean(size && trackWidth > size.width)

  useLayoutEffect(() => {
    const region = viewport.current!
    const measure = () => {
      const width = region.clientWidth
      const height = region.clientHeight
      const gap = Number.parseFloat(getComputedStyle(region).columnGap)
      setSize(previous => width > gap && height > 0
        ? previous?.width === width && previous.height === height && previous.gap === gap ? previous : { width, height, gap }
        : null)
      setScrollLeft(region.scrollLeft)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(region)
    measure()
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
    const previews = new IntersectionObserver(entries => {
      for (const { target, isIntersecting, intersectionRatio } of entries) {
        if (!isIntersecting || intersectionRatio < .1 || !(target instanceof HTMLImageElement)) continue
        previews.unobserve(target)
        const id = target.dataset.previewId
        if (!target.isConnected || !id || seenPreviews.current.has(id)) continue
        seenPreviews.current.add(id)
        if (!reducedMotion.matches) target.classList.add('preview-entering')
      }
    }, { root: region, threshold: .1 })
    previewObserver.current = previews
    return () => {
      observer.disconnect()
      previews.disconnect()
      previewObserver.current = null
    }
  }, [])

  const trackPreview = useCallback((image: HTMLImageElement | null) => {
    if (image) return () => previewObserver.current?.unobserve(image)
  }, [])

  useEffect(() => {
    if (pages && size && trackWidth - scrollLeft - size.width <= size.width / 2) onNearEnd?.()
  }, [pages, size, trackWidth, scrollLeft, onNearEnd])

  function tile(item: MediaItem) {
    return <article className="memory-card" key={item.id}>
      <button className="memory-image" onClick={() => onOpen(item)} aria-label={`Open ${item.kind}: ${item.caption || item.filename}`}>
        <img ref={trackPreview} data-preview-id={item.id} src={item.previewUrl} alt="" loading="lazy" decoding="async"
          onAnimationEnd={event => event.currentTarget.classList.remove('preview-entering')} onError={event => {
          event.currentTarget.closest('button')?.classList.add('preview-unavailable')
        }} onLoad={event => {
          const image = event.currentTarget
          image.closest('button')?.classList.remove('preview-unavailable')
          if (!seenPreviews.current.has(item.id)) previewObserver.current?.observe(image)
        }} />
        <span className="preview-error">Preview unavailable</span>
        {item.kind === 'video' && <span className="video-badge" aria-hidden="true">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><path d="M3 1v10l8-5z" /></svg>
          {item.duration ? `${Math.floor(item.duration / 60)}:${String(Math.floor(item.duration % 60)).padStart(2, '0')}` : ''}
        </span>}
      </button>
    </article>
  }

  const tiles = pages && size && galleryPageWindow(pages.length, size, scrollLeft, focusedPage).map(index => {
    const page = pages[index]
    return <div className="gallery-page" key={page[0].items[0].id}
      style={{ left: index * stride }}
      onFocus={() => setFocusedPage(index)}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocusedPage(null) }}>
        {page.map(row => <div className="gallery-row" key={row.items[0].id} style={{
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
    onScroll={event => setScrollLeft(event.currentTarget.scrollLeft)}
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
      </defs>
    </svg>
    {pages ? <div className="gallery-pages" style={{ width: trackWidth }}>{tiles}</div>
      : <p className="error-message" role="alert">Could not arrange these memories. Try resizing the window or reloading the wall.</p>}
  </div>
}
