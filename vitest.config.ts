import { createHmac } from 'node:crypto'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

const key = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
const mac = createHmac('sha256', Buffer.from(key, 'hex')).update('test-password-only').digest('hex')

export default defineConfig({
  plugins: [cloudflareTest({
    wrangler: { configPath: './wrangler.jsonc' },
    miniflare: {
      bindings: {
        PASSWORD_VERIFIER: `hmac-sha256$${key}$${mac}`,
        TEST_MIGRATIONS: await readD1Migrations('./migrations'),
      },
    },
  })],
  test: { include: ['tests/**/*.test.ts'], testTimeout: 30_000 },
})
