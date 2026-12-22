const preferenceKey = 'wethinkshere:interaction-sounds'

export type InteractionSound = 'open' | 'add' | 'saved' | 'sent' | 'received'
type Tone = { pitch: number; endPitch?: number; delay: number; duration: number }

const cues: Record<InteractionSound, readonly Tone[]> = {
  open: [{ pitch: 380, endPitch: 750, delay: 0, duration: 0.1 }],
  add: [{ pitch: 590, endPitch: 520, delay: 0, duration: 0.14 }],
  saved: [
    { pitch: 660, delay: 0, duration: 0.16 },
    { pitch: 880, delay: 0.1, duration: 0.19 },
  ],
  sent: [{ pitch: 520, endPitch: 1040, delay: 0, duration: 0.07 }],
  received: [
    { pitch: 990, delay: 0, duration: 0.09 },
    { pitch: 740, delay: 0.08, duration: 0.14 },
  ],
}

function readPreference() {
  try {
    return localStorage.getItem(preferenceKey) === 'on'
  } catch (failure) {
    console.warn('Could not read the interaction sound preference.', failure)
    return false
  }
}

function playCue(output: AudioContext, cue: InteractionSound) {
  const now = output.currentTime
  for (const { pitch, endPitch, delay, duration } of cues[cue]) {
    const start = now + delay
    const end = start + duration
    const tone = output.createOscillator()
    const envelope = output.createGain()
    tone.frequency.setValueAtTime(pitch, start)
    if (endPitch) tone.frequency.exponentialRampToValueAtTime(endPitch, end)
    envelope.gain.setValueAtTime(0.0001, start)
    envelope.gain.exponentialRampToValueAtTime(0.075, start + 0.008)
    envelope.gain.exponentialRampToValueAtTime(0.0001, end)
    tone.connect(envelope)
    envelope.connect(output.destination)
    tone.onended = () => {
      tone.disconnect()
      envelope.disconnect()
    }
    tone.start(start)
    tone.stop(end)
  }
}

export function createInteractionSounds() {
  let enabled = readPreference()
  let audio: AudioContext | undefined

  function stop() {
    const output = audio
    audio = undefined
    if (output && output.state !== 'closed') {
      void output.close().catch(failure => console.warn('Could not close the interaction sound output.', failure))
    }
  }

  return {
    get enabled() { return enabled },
    setEnabled(next: boolean) {
      enabled = next
      if (!enabled) stop()
      try {
        localStorage.setItem(preferenceKey, enabled ? 'on' : 'off')
        return true
      } catch (failure) {
        console.warn('Could not save the interaction sound preference.', failure)
        return false
      }
    },
    async play(cue: InteractionSound) {
      if (!enabled || document.hidden) return
      // Saves can complete outside the click that unlocked audio. Don't queue a chime for later playback.
      if (cue === 'saved' && audio?.state !== 'running') return
      if (typeof AudioContext !== 'function') throw new Error('Web Audio is not supported in this browser.')
      const output = audio ??= new AudioContext()
      try {
        if (output.state !== 'running') await output.resume()
      } catch (failure) {
        if (audio === output) throw failure
      }
      if (audio !== output || document.hidden) return
      if (output.state !== 'running') throw new Error('The browser did not start audio.')
      playCue(output, cue)
    },
    stop,
  }
}
