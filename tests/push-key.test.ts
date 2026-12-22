import { expect, it } from 'vitest'
import { subscribedWithKey } from '../src/push-key'
import { fromBase64Url } from '../worker/web-push'

const key = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8'

it('detects when the server push key changed since this device subscribed', () => {
  const bytes = fromBase64Url(key)
  expect(subscribedWithKey(bytes.slice().buffer, key)).toBe(true)
  const rotated = bytes.slice()
  rotated[40] ^= 1
  expect(subscribedWithKey(rotated.buffer, key)).toBe(false)
  expect(subscribedWithKey(null, key)).toBe(false)
})
