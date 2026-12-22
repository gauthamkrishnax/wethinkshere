import { describe, expect, it } from 'vitest'
import { CHAT_TYPES, parseGeneratedChat, pickChatType } from '../shared/little-us-chat'

const message = (speaker: string, motion = 'talk', text = 'Hey you') => ({ speaker, text, motion })
const valid = (overrides: Record<string, unknown> = {}) => ({
  summary: 'They argue about biryani and make up.',
  messages: [
    message('ash'), message('mr-nair', 'laugh'), message('ash', 'fight'),
    message('mr-nair', 'sad'), message('ash', 'kiss'), message('mr-nair', 'sleep'),
  ],
  ...overrides,
})

describe('pickChatType', () => {
  it('never repeats the previous type and can reach every other type', () => {
    const others = CHAT_TYPES.filter(type => type.id !== 'silly')
    const picked = others.map((_, index) => pickChatType('silly', () => index / others.length))
    expect(picked).not.toContain('silly')
    expect(new Set(picked).size).toBe(others.length)
  })

  it('can pick any type for the first chat', () => {
    expect(pickChatType(null, () => 0)).toBe(CHAT_TYPES[0].id)
    expect(pickChatType(null, () => .9999)).toBe(CHAT_TYPES.at(-1)!.id)
  })
})

describe('parseGeneratedChat', () => {
  it('trims and accepts a valid chat', () => {
    const chat = parseGeneratedChat(JSON.stringify(valid({ summary: '  A summary  ' })), 'teasing')
    expect(chat.summary).toBe('A summary')
    expect(chat.messages).toHaveLength(6)
  })

  it.each([
    ['not JSON', '{'],
    ['too few messages', JSON.stringify(valid({ messages: valid().messages.slice(0, 5) }))],
    ['too many messages', JSON.stringify(valid({ messages: Array.from({ length: 13 }, (_, i) => message(i % 2 ? 'ash' : 'mr-nair')) }))],
    ['an unknown speaker', JSON.stringify(valid({ messages: [...valid().messages.slice(1), message('bob')] }))],
    ['only one speaker', JSON.stringify(valid({ messages: Array.from({ length: 6 }, () => message('ash')) }))],
    ['an unknown motion', JSON.stringify(valid({ messages: [...valid().messages.slice(1), message('ash', 'dance')] }))],
    ['an empty text', JSON.stringify(valid({ messages: [...valid().messages.slice(1), message('ash', 'talk', '   ')] }))],
    ['a long text', JSON.stringify(valid({ messages: [...valid().messages.slice(1), message('ash', 'talk', 'x'.repeat(281))] }))],
    ['an empty summary', JSON.stringify(valid({ summary: ' ' }))],
    ['a long summary', JSON.stringify(valid({ summary: 'x'.repeat(141) }))],
    ['a mismatched type', JSON.stringify(valid({ type: 'sad' }))],
  ])('rejects %s', (_, raw) => {
    expect(() => parseGeneratedChat(raw, 'teasing')).toThrow()
  })

  it('requires a goodnight chat to end asleep', () => {
    const awake = valid({ messages: [...valid().messages.slice(0, 5), message('mr-nair', 'kiss')] })
    expect(() => parseGeneratedChat(JSON.stringify(awake), 'goodnight')).toThrow()
    expect(parseGeneratedChat(JSON.stringify(valid()), 'goodnight').messages.at(-1)!.motion).toBe('sleep')
  })
})
