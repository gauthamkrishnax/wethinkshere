// Web Push (RFC 8030) with message encryption (RFC 8291) and VAPID (RFC 8292), using Web Crypto only.

export interface VapidKeys { publicKey: string; privateKey: string; subject: string }
export interface PushTarget { endpoint: string; p256dh: string; auth: string }

const encoder = new TextEncoder()
const RECORD_SIZE = 4096
const TOKEN_LIFETIME_S = 12 * 60 * 60

export function toBase64Url(bytes: Uint8Array): string {
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64Url(value: string): Uint8Array {
  if (!/^[\w-]*$/.test(value)) throw new Error('Invalid base64url value.')
  const text = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4))
  return Uint8Array.from(text, char => char.charCodeAt(0))
}

function decodedLength(value: string): number {
  try {
    return fromBase64Url(value).length
  } catch {
    return -1
  }
}

export const isP256PublicKey = (value: string) => decodedLength(value) === 65 && fromBase64Url(value)[0] === 4
export const isAuthSecret = (value: string) => decodedLength(value) === 16

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8))
}

const pointJwk = (point: Uint8Array): JsonWebKey => ({
  kty: 'EC', crv: 'P-256', x: toBase64Url(point.slice(1, 33)), y: toBase64Url(point.slice(33, 65)),
})

export async function encryptPayload(payload: Uint8Array, uaPublic: Uint8Array, authSecret: Uint8Array, options: {
  salt?: Uint8Array
  serverKeys?: { privateKey: CryptoKey; publicKey: Uint8Array }
} = {}): Promise<Uint8Array> {
  const salt = options.salt ?? crypto.getRandomValues(new Uint8Array(16))
  let server = options.serverKeys
  if (!server) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']) as CryptoKeyPair
    server = { privateKey: pair.privateKey, publicKey: new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer) }
  }
  const subscriber = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  // workerd expects the standard `public` member; workers-types renames it to `$public`.
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: subscriber } as SubtleCryptoDeriveKeyAlgorithm, server.privateKey, 256))
  const ikm = await hkdf(authSecret, ecdhSecret, concat(encoder.encode('WebPush: info\0'), uaPublic, server.publicKey), 32)
  const cek = await hkdf(salt, ikm, encoder.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, encoder.encode('Content-Encoding: nonce\0'), 12)
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  // A single record: the payload followed by the final-record delimiter.
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(payload, Uint8Array.of(2))))
  const header = new Uint8Array(21)
  header.set(salt)
  new DataView(header.buffer).setUint32(16, RECORD_SIZE)
  header[20] = server.publicKey.length
  return concat(header, server.publicKey, ciphertext)
}

export async function vapidAuthorization(endpoint: string, keys: VapidKeys, now = Date.now()): Promise<string> {
  const head = toBase64Url(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const claims = toBase64Url(encoder.encode(JSON.stringify({
    aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + TOKEN_LIFETIME_S, sub: keys.subject,
  })))
  const signer = await crypto.subtle.importKey('jwk', { ...pointJwk(fromBase64Url(keys.publicKey)), d: keys.privateKey },
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer, encoder.encode(`${head}.${claims}`)))
  return `vapid t=${head}.${claims}.${toBase64Url(signature)}, k=${keys.publicKey}`
}

export function parseVapid(env: { VAPID_PUBLIC_KEY?: string; VAPID_PRIVATE_KEY?: string; VAPID_SUBJECT?: string }): VapidKeys | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim()
  const privateKey = env.VAPID_PRIVATE_KEY?.trim()
  const subject = env.VAPID_SUBJECT?.trim()
  if (!publicKey || !privateKey || !subject) return null
  if (!isP256PublicKey(publicKey)) throw new Error('VAPID_PUBLIC_KEY must be an uncompressed P-256 public key in base64url.')
  if (decodedLength(privateKey) !== 32) throw new Error('VAPID_PRIVATE_KEY must be a 32-byte P-256 private key in base64url.')
  if (!/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(subject)) throw new Error('VAPID_SUBJECT must be a mailto: address or an https: URL.')
  return { publicKey, privateKey, subject }
}

export async function pushRequest(target: PushTarget, payload: unknown, keys: VapidKeys, ttlSeconds: number): Promise<Request> {
  const body = await encryptPayload(encoder.encode(JSON.stringify(payload)), fromBase64Url(target.p256dh), fromBase64Url(target.auth))
  return new Request(target.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidAuthorization(target.endpoint, keys),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttlSeconds),
      Urgency: 'normal',
    },
    body,
  })
}
