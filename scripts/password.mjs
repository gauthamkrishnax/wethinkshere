import { randomBytes, pbkdf2Sync } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'

if (!process.stdin.isTTY) {
  throw new Error('Run this command in an interactive terminal. Do not pass passwords in command arguments.')
}
const output = new Writable({ write(_chunk, _encoding, done) { done() } })
const prompt = createInterface({ input: process.stdin, output, terminal: true })
try {
  process.stderr.write('Shared password (5-256 characters; input hidden): ')
  const password = await prompt.question('')
  process.stderr.write('\nConfirm password (input hidden): ')
  const confirmation = await prompt.question('')
  process.stderr.write('\n')
  if (password.length < 5 || password.length > 256) throw new Error('Use 5-256 characters.')
  if (password !== confirmation) throw new Error('Passwords do not match.')
  const salt = randomBytes(16)
  const hash = pbkdf2Sync(password, salt, 600_000, 32, 'sha256')
  const verifier = `pbkdf2-sha256$600000$${salt.toString('hex')}$${hash.toString('hex')}`
  if (process.argv.includes('--secrets')) {
    process.stderr.write('Public login hint (input hidden; leave blank to remove it): ')
    const hint = (await prompt.question('')).trim()
    process.stderr.write('\n')
    if (hint && hint.toLowerCase() === password.trim().toLowerCase()) {
      throw new Error('The public hint must not be the password.')
    }
    process.stdout.write(`${JSON.stringify({ PASSWORD_VERIFIER: verifier, PASSWORD_HINT: hint || null })}\n`)
  } else if (process.argv.includes('--verifier')) {
    process.stdout.write(`${verifier}\n`)
  } else {
    await writeFile('.dev.vars', `PASSWORD_VERIFIER="${verifier}"\n`, { flag: 'wx', mode: 0o600 })
    process.stderr.write('Created .dev.vars for local development only. It is ignored by git.\n')
  }
} finally {
  prompt.close()
}
