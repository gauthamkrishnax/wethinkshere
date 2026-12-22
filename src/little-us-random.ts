export function pickNextClip<T>(
  clips: readonly T[],
  previous: T | null,
  random = Math.random,
): T | undefined {
  if (!clips.length) return undefined
  const choices = clips.length > 1 && previous !== null
    ? clips.filter(clip => clip !== previous)
    : clips
  return choices[Math.floor(random() * choices.length)]
}
