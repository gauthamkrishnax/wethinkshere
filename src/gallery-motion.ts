export type DriftState = { position: number; direction: 1 | -1 }

const maxFrameSeconds = .1
const maxTiltDegrees = 1.2

export const driftSecondsPerScreen = 25

export function driftStep({ position, direction }: DriftState, { maxScroll, elapsed, speed, moreComing }: {
  maxScroll: number; elapsed: number; speed: number; moreComing: boolean
}): DriftState {
  if (maxScroll <= 0) return { position: 0, direction: 1 }
  const next = Math.min(Math.max(0, position), maxScroll) + direction * speed * Math.min(elapsed, maxFrameSeconds)
  if (next >= maxScroll) return { position: maxScroll, direction: moreComing ? 1 : -1 }
  if (next <= 0) return { position: 0, direction: 1 }
  return { position: next, direction }
}

export function tileTilt(id: string) {
  // FNV-1a keeps the angle stable for a memory across renders and reloads.
  let hash = 2166136261
  for (let index = 0; index < id.length; index++) hash = Math.imul(hash ^ id.charCodeAt(index), 16777619)
  return ((hash >>> 0) / 0xffffffff * 2 - 1) * maxTiltDegrees
}
