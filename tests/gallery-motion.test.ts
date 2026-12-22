import { describe, expect, it } from 'vitest'
import { driftStep, tileTilt } from '../src/gallery-motion'

describe('driftStep', () => {
  const track = { maxScroll: 1000, speed: 20, moreComing: false }

  it('moves in the current direction by speed times elapsed seconds', () => {
    expect(driftStep({ position: 100, direction: 1 }, { ...track, elapsed: .05 })).toEqual({ position: 101, direction: 1 })
    expect(driftStep({ position: 100, direction: -1 }, { ...track, elapsed: .05 })).toEqual({ position: 99, direction: -1 })
  })

  it('caps long frame gaps so returning to the tab does not jump', () => {
    expect(driftStep({ position: 100, direction: 1 }, { ...track, elapsed: 30 })).toEqual({ position: 102, direction: 1 })
  })

  it('bounces back at the end once every memory is loaded', () => {
    expect(driftStep({ position: 999.5, direction: 1 }, { ...track, elapsed: .1 })).toEqual({ position: 1000, direction: -1 })
  })

  it('waits at the end while more memories are coming', () => {
    expect(driftStep({ position: 999.5, direction: 1 }, { ...track, moreComing: true, elapsed: .1 }))
      .toEqual({ position: 1000, direction: 1 })
  })

  it('turns around again at the start', () => {
    expect(driftStep({ position: .5, direction: -1 }, { ...track, elapsed: .1 })).toEqual({ position: 0, direction: 1 })
  })

  it('resyncs from a position outside the track and stays still when nothing overflows', () => {
    expect(driftStep({ position: 1500, direction: 1 }, { ...track, elapsed: 0 })).toEqual({ position: 1000, direction: -1 })
    expect(driftStep({ position: 40, direction: -1 }, { ...track, maxScroll: 0, elapsed: .1 })).toEqual({ position: 0, direction: 1 })
  })
})

describe('tileTilt', () => {
  it('gives each memory a stable small angle', () => {
    const ids = Array.from({ length: 200 }, (_, index) => `memory-${index}`)
    const angles = ids.map(tileTilt)
    expect(ids.map(tileTilt)).toEqual(angles)
    expect(angles.every(angle => Math.abs(angle) >= 1 && Math.abs(angle) <= 2.5)).toBe(true)
    expect(angles.some(angle => angle > 2)).toBe(true)
    expect(angles.some(angle => angle < -2)).toBe(true)
  })
})
