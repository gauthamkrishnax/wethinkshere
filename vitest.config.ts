import { pbkdf2Sync } from 'node:crypto'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

const salt = '0123456789abcdef0123456789abcdef'
const hash = pbkdf2Sync('test-password-only', Buffer.from(salt, 'hex'), 600_000, 32, 'sha256').toString('hex')

export default defineConfig({
  plugins: [cloudflareTest({
    wrangler: { configPath: './wrangler.jsonc' },
    miniflare: {
      bindings: {
        PASSWORD_VERIFIER: `pbkdf2-sha256$600000$${salt}$${hash}`,
        TEST_MIGRATIONS: await readD1Migrations('./migrations'),
      },
    },
  })],
  test: { include: ['tests/**/*.test.ts'], testTimeout: 30_000 },
})
