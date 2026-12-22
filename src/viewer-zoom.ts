export function prefersReducedMotion() {
  return matchMedia('(prefers-reduced-motion: reduce)').matches
}

type Box = { x: number; y: number; width: number; height: number }

const openTiming = { duration: 320, easing: 'cubic-bezier(.2, .8, .25, 1)' }
const closeTiming = { duration: 240, easing: 'cubic-bezier(.4, 0, .7, .2)' }

function fitted(box: DOMRect, aspect: number): Box {
  const width = Math.min(box.width, box.height * aspect)
  const height = width / aspect
  return { x: box.left + (box.width - width) / 2, y: box.top + (box.height - height) / 2, width, height }
}

// Transform that places the viewer's fitted media exactly over the tile's fitted preview.
function tileTransform(media: HTMLElement, tile: Element, aspect: number) {
  const to = fitted(media.getBoundingClientRect(), aspect)
  const from = fitted(tile.getBoundingClientRect(), aspect)
  const dx = from.x + from.width / 2 - (to.x + to.width / 2)
  const dy = from.y + from.height / 2 - (to.y + to.height / 2)
  return `translate(${dx}px, ${dy}px) scale(${from.width / to.width})`
}

function chrome(dialog: HTMLElement, direction: 'in' | 'out', timing: KeyframeAnimationOptions) {
  const hidden = { opacity: 0 }
  const shown = { opacity: 1 }
  const frames = direction === 'in' ? [hidden, shown] : [shown, hidden]
  const background = direction === 'in'
    ? [{ backgroundColor: 'transparent' }, {}]
    : [{}, { backgroundColor: 'transparent' }]
  return [
    dialog.animate(background, { ...timing, fill: 'forwards' }),
    ...[...dialog.querySelectorAll('.viewer-toolbar, .viewer-detail')].map(part => part.animate(frames, { ...timing, fill: 'forwards' })),
  ]
}

export function zoomOpen(dialog: HTMLElement, media: HTMLElement, tile: Element | null, aspect: number) {
  if (!tile || prefersReducedMotion()) return
  media.animate([{ transform: tileTransform(media, tile, aspect) }, { transform: 'none' }], openTiming)
  chrome(dialog, 'in', openTiming)
}

export async function zoomClose(dialog: HTMLElement, media: HTMLElement, tile: Element | null, aspect: number) {
  if (prefersReducedMotion()) return
  const animations = chrome(dialog, 'out', closeTiming)
  animations.push(tile
    ? media.animate([{ transform: 'none' }, { transform: tileTransform(media, tile, aspect) }], { ...closeTiming, fill: 'forwards' })
    : media.animate([{ opacity: 1 }, { opacity: 0 }], { ...closeTiming, fill: 'forwards' }))
  await Promise.allSettled(animations.map(animation => animation.finished))
}
