import { describe, expect, it } from 'vitest'
import { encryptPayload, fromBase64Url, parseVapid, toBase64Url, vapidAuthorization } from '../worker/web-push'

// RFC 8291 Appendix A.
const vector = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  header: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  ciphertext: '8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ',
}

function jwk(publicKey: string, privateKey?: string): JsonWebKey {
  const point = fromBase64Url(publicKey)
  return {
    kty: 'EC', crv: 'P-256', ext: true,
    x: toBase64Url(point.slice(1, 33)), y: toBase64Url(point.slice(33, 65)),
    ...(privateKey ? { d: privateKey } : {}),
  }
}

describe('web push encryption', () => {
  it('matches the RFC 8291 example message', async () => {
    const privateKey = await crypto.subtle.importKey('jwk', jwk(vector.asPublic, vector.asPrivate),
      { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
    const body = await encryptPayload(new TextEncoder().encode(vector.plaintext), fromBase64Url(vector.uaPublic), fromBase64Url(vector.auth), {
      salt: fromBase64Url(vector.salt),
      serverKeys: { privateKey, publicKey: fromBase64Url(vector.asPublic) },
    })
    expect(toBase64Url(body.slice(0, 86))).toBe(vector.header)
    expect(toBase64Url(body.slice(86))).toBe(vector.ciphertext)
  })

  it('uses a fresh salt and server key for every message', async () => {
    const payload = new TextEncoder().encode('{"type":"memory"}')
    const [a, b] = await Promise.all([1, 2].map(() => encryptPayload(payload, fromBase64Url(vector.uaPublic), fromBase64Url(vector.auth))))
    expect(toBase64Url(a.slice(0, 16))).not.toBe(toBase64Url(b.slice(0, 16)))
    expect(toBase64Url(a.slice(21, 86))).not.toBe(toBase64Url(b.slice(21, 86)))
  })
})

describe('VAPID', () => {
  const keys = { publicKey: vector.asPublic, privateKey: vector.asPrivate, subject: 'mailto:us@example.com' }

  it('signs a short-lived token for the push service origin', async () => {
    const now = Date.UTC(2026, 11, 22)
    const header = await vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', keys, now)
    const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header)
    expect(match).not.toBeNull()
    const [, head, claims, signature, k] = match!
    expect(k).toBe(vector.asPublic)
    expect(JSON.parse(new TextDecoder().decode(fromBase64Url(head)))).toEqual({ typ: 'JWT', alg: 'ES256' })
    expect(JSON.parse(new TextDecoder().decode(fromBase64Url(claims)))).toEqual({
      aud: 'https://fcm.googleapis.com', exp: now / 1000 + 12 * 60 * 60, sub: 'mailto:us@example.com',
    })
    const verifier = await crypto.subtle.importKey('jwk', jwk(vector.asPublic), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifier, fromBase64Url(signature),
      new TextEncoder().encode(`${head}.${claims}`))).toBe(true)
  })

  it('reads configured keys and rejects missing or malformed ones', () => {
    const env = { VAPID_PUBLIC_KEY: ` ${keys.publicKey} `, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: keys.subject }
    expect(parseVapid(env)).toEqual(keys)
    expect(parseVapid({ ...env, VAPID_PRIVATE_KEY: undefined })).toBeNull()
    expect(() => parseVapid({ ...env, VAPID_PUBLIC_KEY: 'short' })).toThrow(/VAPID_PUBLIC_KEY/)
    expect(() => parseVapid({ ...env, VAPID_SUBJECT: 'us@example.com' })).toThrow(/VAPID_SUBJECT/)
  })
})
