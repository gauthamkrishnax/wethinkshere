import type { ChatMessage, ChatMotion, ChatSpeaker } from '../shared/little-us-chat'

export const typingDelay = (text: string) => Math.min(2200, 700 + [...text].length * 30)

export interface ThreadPlayback {
  signal: AbortSignal
  wait(ms: number): Promise<void>
  play(motion: ChatMotion): Promise<void>
  onTyping(speaker: ChatSpeaker | null): void
  onShow(count: number): void
}

export async function playThread(messages: readonly ChatMessage[], playback: ThreadPlayback): Promise<void> {
  const { signal } = playback
  for (const [index, message] of messages.entries()) {
    if (signal.aborted) return
    playback.onTyping(message.speaker)
    await playback.wait(typingDelay(message.text))
    if (signal.aborted) return
    playback.onTyping(null)
    playback.onShow(index + 1)
    await playback.play(message.motion)
  }
}

export async function loopMotion(motion: ChatMotion, stage: {
  signal: AbortSignal
  play(motion: ChatMotion): Promise<boolean>
}): Promise<void> {
  while (!stage.signal.aborted) {
    if (!await stage.play(motion)) return
  }
}
