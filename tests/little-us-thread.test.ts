import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '../shared/little-us-chat'
import { loopMotion, playThread, typingDelay } from '../src/little-us-thread'

const messages: ChatMessage[] = [
  { speaker: 'ash', text: 'Hi', motion: 'talk' },
  { speaker: 'mr-nair', text: 'Hello you', motion: 'kiss' },
]

describe('typingDelay', () => {
  it('grows with the message but stays between bounds', () => {
    expect(typingDelay('')).toBe(700)
    expect(typingDelay('x'.repeat(40))).toBeGreaterThan(typingDelay('x'))
    expect(typingDelay('x'.repeat(280))).toBe(2200)
  })
})

describe('playThread', () => {
  function recorder(stopAfter?: string) {
    const events: string[] = []
    const controller = new AbortController()
    const log = (entry: string) => {
      events.push(entry)
      if (entry === stopAfter) controller.abort()
    }
    return {
      events, controller,
      options: {
        signal: controller.signal,
        wait: async (ms: number) => log(`wait ${ms}`),
        play: async (motion: string) => log(`play ${motion}`),
        onTyping: (speaker: string | null) => log(`typing ${speaker}`),
        onShow: (count: number) => log(`show ${count}`),
      },
    }
  }

  it('types, shows each message, and waits for its animation before the next', async () => {
    const { events, options } = recorder()
    await playThread(messages, options)
    expect(events).toEqual([
      'typing ash', `wait ${typingDelay('Hi')}`, 'typing null', 'show 1', 'play talk',
      'typing mr-nair', `wait ${typingDelay('Hello you')}`, 'typing null', 'show 2', 'play kiss',
    ])
  })

  it('stops as soon as it is aborted', async () => {
    const { events, options } = recorder('play talk')
    await playThread(messages, options)
    expect(events.at(-1)).toBe('play talk')
  })
})

describe('loopMotion', () => {
  it('replays the motion until aborted', async () => {
    const controller = new AbortController()
    let plays = 0
    await loopMotion('kiss', {
      signal: controller.signal,
      play: async motion => {
        expect(motion).toBe('kiss')
        if (++plays === 3) controller.abort()
        return true
      },
    })
    expect(plays).toBe(3)
  })

  it('stops when the stage cannot animate instead of spinning', async () => {
    let plays = 0
    await loopMotion('talk', { signal: new AbortController().signal, play: async () => { plays++; return false } })
    expect(plays).toBe(1)
  })
})
