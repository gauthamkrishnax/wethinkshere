import { afterEach, expect, it, vi } from 'vitest'
import { createInteractionSounds } from '../../src/interaction-sounds'

function browserAudio() {
  const start = vi.fn<(time: number) => void>()
  const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} }
  const output = {
    state: 'suspended' as AudioContextState,
    currentTime: 1,
    destination: {},
    resume: vi.fn(async () => { output.state = 'running' }),
    close: vi.fn(async () => { output.state = 'closed' }),
    createOscillator: () => ({ frequency: param, start, stop() {}, connect() {}, disconnect() {} }),
    createGain: () => ({ gain: param, connect() {}, disconnect() {} }),
  }
  const AudioContext = vi.fn(function () { return output })
  const preferences = new Map<string, string>()
  vi.stubGlobal('AudioContext', AudioContext)
  vi.stubGlobal('document', { hidden: false })
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => preferences.get(key) ?? null,
    setItem: (key: string, value: string) => { preferences.set(key, value) },
  })
  return { output, AudioContext, start }
}

afterEach(() => vi.unstubAllGlobals())

it('starts silent and remembers opting in or out without playing on reload', async () => {
  const { AudioContext, start, output } = browserAudio()
  const sounds = createInteractionSounds()

  expect(sounds.enabled).toBe(false)
  await sounds.play('open')
  expect(AudioContext).not.toHaveBeenCalled()

  expect(sounds.setEnabled(true)).toBe(true)
  expect(createInteractionSounds().enabled).toBe(true)
  expect(AudioContext).not.toHaveBeenCalled()
  await sounds.play('open')
  expect(start).toHaveBeenCalledTimes(1)

  expect(sounds.setEnabled(false)).toBe(true)
  expect(output.close).toHaveBeenCalledTimes(1)
  expect(createInteractionSounds().enabled).toBe(false)
  await sounds.play('add')
  expect(start).toHaveBeenCalledTimes(1)
})

it('plays an ordered two-note save chime only after the browser audio has started', async () => {
  const { AudioContext, start } = browserAudio()
  const sounds = createInteractionSounds()
  sounds.setEnabled(true)

  await sounds.play('saved')
  expect(AudioContext).not.toHaveBeenCalled()
  await sounds.play('add')
  start.mockClear()
  await sounds.play('saved')

  expect(start).toHaveBeenCalledTimes(2)
  expect(start.mock.calls[1][0]).toBeGreaterThan(start.mock.calls[0][0])
})

it('does not play a queued sound when muted before the browser resumes audio', async () => {
  const { start, output } = browserAudio()
  let finishResume!: () => void
  output.resume.mockImplementationOnce(() => new Promise(resolve => { finishResume = resolve }))
  const sounds = createInteractionSounds()
  sounds.setEnabled(true)

  const playing = sounds.play('open')
  expect(output.resume).toHaveBeenCalledTimes(1)
  sounds.setEnabled(false)
  finishResume()
  await playing

  expect(start).not.toHaveBeenCalled()
})
