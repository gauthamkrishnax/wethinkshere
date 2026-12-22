import { flushSync } from 'react-dom'

const transitionName = 'memory-open'

export function prefersReducedMotion() {
  return matchMedia('(prefers-reduced-motion: reduce)').matches
}

// Morphs `from` into the element returned by `to` after `update` renders, when supported.
export function morphMemory(update: () => void, from: Element | null, to: () => Element | null) {
  if (!(from instanceof HTMLElement) || typeof document.startViewTransition !== 'function' || prefersReducedMotion()) {
    update()
    return
  }
  let target: HTMLElement | null = null
  from.style.setProperty('view-transition-name', transitionName)
  const transition = document.startViewTransition(() => {
    from.style.removeProperty('view-transition-name')
    flushSync(update)
    const element = to()
    if (element instanceof HTMLElement) {
      target = element
      element.style.setProperty('view-transition-name', transitionName)
    }
  })
  // A skipped transition is purely cosmetic: the update above still applies.
  transition.ready.catch(() => undefined)
  const clear = () => { target?.style.removeProperty('view-transition-name') }
  transition.finished.then(clear, clear)
}
