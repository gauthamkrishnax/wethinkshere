import { webcrypto } from 'node:crypto'

const subject = process.argv.slice(2).find(arg => !arg.startsWith('--'))
if (!subject || !/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(subject)) {
  throw new Error('Pass a contact for push services, for example: pnpm push:keys mailto:you@example.com')
}
const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
const jwk = await webcrypto.subtle.exportKey('jwk', pair.privateKey)
const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64url')
const values = { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: jwk.d, VAPID_SUBJECT: subject }

if (process.argv.includes('--secrets')) {
  process.stdout.write(`${JSON.stringify(values)}\n`)
} else {
  process.stdout.write(Object.entries(values).map(([name, value]) => `${name}="${value}"`).join('\n') + '\n')
  process.stderr.write('Append these lines to the ignored .dev.vars file. Use separate keys for production.\n')
}
