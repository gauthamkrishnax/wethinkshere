export function decodeKey(value: string): Uint8Array<ArrayBuffer> {
  const text = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4))
  return Uint8Array.from(text, char => char.charCodeAt(0))
}

/** True when an existing subscription was made with the server's current VAPID public key. */
export function subscribedWithKey(existing: ArrayBuffer | null, serverKey: string): boolean {
  if (!existing) return false
  const a = new Uint8Array(existing)
  const b = decodeKey(serverKey)
  return a.length === b.length && a.every((byte, index) => byte === b[index])
}
