export const CHAT_MOTIONS = ['kiss', 'talk', 'laugh', 'fight', 'sleep', 'sad'] as const
export const CHAT_SPEAKERS = ['ash', 'mr-nair'] as const
export const PROFILE_LIMIT = 2000
export const MESSAGE_LIMIT = 280
export const SUMMARY_LIMIT = 140
export const MIN_MESSAGES = 6
export const MAX_MESSAGES = 12
export const CHAT_REUSE_MS = 2 * 60 * 60 * 1000
export const SUMMARY_CONTEXT = 30

export const CHAT_TYPES = [
  { id: 'flirty', label: 'Flirty', tone: 'Playful flirting and compliments.' },
  { id: 'teasing', label: 'Teasing', tone: 'Affectionate teasing and banter.' },
  { id: 'fighting', label: 'Fighting', tone: 'A heated but harmless argument that usually makes up by the end.' },
  { id: 'sad', label: 'Sad', tone: 'One of them is down and the other comforts them.' },
  { id: 'loving', label: 'Loving', tone: 'Sincere, warm affection.' },
  { id: 'goodnight', label: 'Goodnight', tone: 'The last messages before falling asleep. The final message must use the sleep animation.' },
  { id: 'good-morning', label: 'Good morning', tone: 'Sleepy first texts of the day.' },
  { id: 'missing-you', label: 'Missing you', tone: 'Apart for the day and counting the hours until they meet.' },
  { id: 'food-debate', label: 'Food debate', tone: 'Deciding what to eat while neither will decide.' },
  { id: 'jealous', label: 'Jealous', tone: 'A small, silly sulk that ends in reassurance.' },
  { id: 'silly', label: 'Silly', tone: 'Inside jokes and nonsense.' },
  { id: 'planning-date', label: 'Planning a date', tone: 'Excitedly planning a date or a trip together.' },
  { id: 'sick-care', label: 'Taking care', tone: 'One feels unwell and the other fusses over them.' },
  { id: 'apology', label: 'Apology', tone: 'Making up after a small disagreement.' },
  { id: 'hype', label: 'Hype', tone: 'Cheering each other on before something big.' },
  { id: 'bored', label: 'Bored', tone: 'Trading random thoughts back and forth.' },
  { id: 'pointless-argument', label: 'Silly argument', tone: 'A dramatic debate about something trivial.' },
] as const

export type ChatMotion = typeof CHAT_MOTIONS[number]
export type ChatSpeaker = typeof CHAT_SPEAKERS[number]
export type ChatType = typeof CHAT_TYPES[number]['id']
export interface ChatMessage { speaker: ChatSpeaker; text: string; motion: ChatMotion }
export interface GeneratedChat { summary: string; messages: ChatMessage[] }
export interface ChatSummary { id: string; type: ChatType; summary: string; createdAt: number }
export interface SavedChat extends ChatSummary { expiresAt: number; messages: ChatMessage[] }
export interface CurrentChat extends SavedChat { fresh: boolean; devRegenerate: boolean }
export interface ChatProfile { text: string; updatedAt: number | null; devRegenerate: boolean }
export interface ChatHistory { items: ChatSummary[]; nextCursor: string | null }

export const chatTypeLabel = (type: ChatType) => CHAT_TYPES.find(entry => entry.id === type)?.label ?? type
export const isChatType = (value: unknown): value is ChatType =>
  CHAT_TYPES.some(entry => entry.id === value)

export function pickChatType(previous: ChatType | null, random = Math.random): ChatType {
  const options = CHAT_TYPES.filter(entry => entry.id !== previous)
  return options[Math.min(options.length - 1, Math.floor(random() * options.length))].id
}

export class InvalidChatError extends Error {}

function fail(reason: string): never {
  throw new InvalidChatError(reason)
}

export function parseGeneratedChat(raw: string, type: ChatType): GeneratedChat {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    fail('not-json')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('not-object')
  const { summary, messages, type: returnedType } = value as Record<string, unknown>
  if (returnedType !== undefined && returnedType !== type) fail('type')
  if (typeof summary !== 'string' || !summary.trim() || [...summary.trim()].length > SUMMARY_LIMIT) fail('summary')
  if (!Array.isArray(messages) || messages.length < MIN_MESSAGES || messages.length > MAX_MESSAGES) fail('count')
  const parsed = messages.map((entry: unknown): ChatMessage => {
    if (!entry || typeof entry !== 'object') fail('message')
    const { speaker, text, motion } = entry as Record<string, unknown>
    if (!CHAT_SPEAKERS.includes(speaker as ChatSpeaker)) fail('speaker')
    if (!CHAT_MOTIONS.includes(motion as ChatMotion)) fail('motion')
    if (typeof text !== 'string' || !text.trim() || [...text.trim()].length > MESSAGE_LIMIT) fail('text')
    return { speaker: speaker as ChatSpeaker, text: text.trim(), motion: motion as ChatMotion }
  })
  if (CHAT_SPEAKERS.some(speaker => !parsed.some(entry => entry.speaker === speaker))) fail('one-speaker')
  if (type === 'goodnight' && parsed.at(-1)!.motion !== 'sleep') fail('goodnight')
  return { summary: summary.trim(), messages: parsed }
}
