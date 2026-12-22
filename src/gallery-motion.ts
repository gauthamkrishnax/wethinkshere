export type DriftState = { position: number; direction: 1 | -1 }

const maxFrameSeconds = .1

export const driftSecondsPerScreen = 9

export function driftStep({ position, direction }: DriftState, { maxScroll, elapsed, speed, moreComing }: {
  maxScroll: number; elapsed: number; speed: number; moreComing: boolean
}): DriftState {
  if (maxScroll <= 0) return { position: 0, direction: 1 }
  const next = Math.min(Math.max(0, position), maxScroll) + direction * speed * Math.min(elapsed, maxFrameSeconds)
  if (next >= maxScroll) return { position: maxScroll, direction: moreComing ? 1 : -1 }
  if (next <= 0) return { position: 0, direction: 1 }
  return { position: next, direction }
}
