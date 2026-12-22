# Agent guidance

## Project and source of truth

WeThinksHere is a private couples space for two people. Phase 1 is a photo and
short-video wall with one shared password, no usernames, and no uploader identity.

Read the [approved phase-1 design](docs/superpowers/specs/2026-12-21-couples-media-wall-design.md)
before working on authentication, storage, uploads, or the wall. It defines
scope, architecture, lifecycle rules, and acceptance criteria.

The repository implements the React/Vite wall and a locally testable Worker,
D1, and R2 integration. Production resource creation, deployment, and acceptance
on both users' phones require explicit operator action. See `README.md` for setup
and limitations; do not infer production readiness from local tests.

## Local workflow

Use pnpm and keep `pnpm-lock.yaml` consistent with dependency changes.
Existing commands from `package.json`:

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start Vite with an API proxy to the local Worker |
| `pnpm dev:worker` | Build and serve the full app in Wrangler locally |
| `pnpm dev:api` | Start the local Worker API against an existing frontend build |
| `pnpm auth:setup` | Interactively create a local verifier in ignored `.dev.vars` |
| `pnpm push:keys mailto:…` | Print VAPID keys; pipe `node scripts/push-keys.mjs --secrets …` into `wrangler secret bulk` |
| `pnpm db:local` | Apply local D1 migrations |
| `pnpm test` | Run Workers-compatible integration and preparation-policy tests |
| `pnpm build` | Check frontend/Worker types and build with Vite |
| `pnpm lint` | Run Oxlint |
| `pnpm deploy:check` | Build and bundle the Worker without deploying |
| `pnpm preview` | Preview the frontend production build |

Do not claim that Vite preview validates Worker, D1, or R2 behavior. Tests use
local emulated resources, not production. Do not replace placeholder production
database IDs or set production secrets without authorization.

## Approved Cloudflare architecture

- Keep the React/Vite frontend; use Workers Static Assets and a same-origin
  Worker API.
- Use D1 for sessions and the media catalogue.
- Use a private R2 bucket for selected media and thumbnails/posters.
- Use Worker bindings for server-side resource access and Worker Secrets for
  secrets. Never expose Cloudflare credentials to the browser.
- Disable public R2 access. A public app shell is acceptable; a public catalogue
  or media URL is not.
- Keep development and production resources separate.

## Authentication and privacy invariants

- Use the shared-password model, not individual accounts or identity tracking.
- Verify passwords server-side with the keyed HMAC-SHA256 verifier (Web Crypto),
  chosen to fit the Workers Free CPU limit; store only the verifier as a secret.
  Its security depends on verifier secrecy and login rate limiting.
- Use random opaque session tokens, store only their hashes in D1, and give
  sessions an absolute 30-day lifetime.
- Use host-only `Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/` cookies.
  Do not store authentication tokens in local storage.
- Logout revokes the current session; password rotation invalidates all sessions.
- Rate-limit login attempts and validate origins for state-changing requests.
- Authenticate every catalogue and media operation, including thumbnails,
  video Range requests, and `HEAD`.
- Default protected responses to `Cache-Control: private, no-store`; do not
  introduce public or offline caches for private media. The service worker
  (`public/sw.js`) only shows notifications; do not add a fetch handler or cache.
- Push payloads carry only the event type; never put media, note text, chat
  lines, or sender details in a notification.
- Never commit secrets or log passwords, tokens, cookies, or private media bodies.

## Media and upload invariants

- Optimize photos in the browser: maximum 2,560-pixel longest edge, no upscaling,
  correct orientation, and preserved transparency where appropriate.
- Start near 85% encoder quality and approximately 480-pixel thumbnails; verify
  visual quality rather than treating encoder settings as a quality guarantee.
- Video optimization is optional and capability-gated. Preserve audio,
  orientation, and aspect ratio.
- Make failures explicit. Offer a supported original upload only with the user's
  knowledge; never silently replace a failed optimization with an original upload.
- Explain unsupported formats. R2 does not transcode files or guarantee playback.
- Store one selected media version plus its preview, not both original and
  optimized media. Never modify or delete the user's local source file.
- Stream authenticated uploads through the Worker into R2; do not buffer whole
  videos in Worker memory.
- Enforce uploaded-photo limits of 25,000,000 bytes and uploaded-video limits of
  80,000,000 bytes server-side, with separate small preview limits.
- Validate file signatures and allowed formats, not just client MIME declarations.
  Reject active formats such as HTML and SVG.
- Generate object keys server-side; never trust supplied filenames as paths.
- Use pending, ready, and deleting states. Only ready records appear in the wall
  or can be retrieved.
- Finalize only after required objects are validated. Make retries safe and
  prevent overwriting finalized media.
- Handle partial R2/D1 failures explicitly. Repeated cleanup must not delete ready
  media; reconcile stale pending uploads and incomplete deletions.
- Support correct video Range responses without bypassing authentication.

## Scope and implementation practices

- Keep changes surgical, typed, and consistent with existing code.
- Surface actionable errors; avoid silent failures and success-shaped fallbacks.
- Keep the wall mobile-first, paginate the catalogue, lazy-load thumbnails, and
  avoid autoplaying full videos in the grid.
- Do not add accounts, albums, public sharing, AI features, Cloudflare Stream,
  heavyweight FFmpeg/WASM, or large-file resumable uploads unless requested.
  The one requested AI feature is the Little Us chat (see the
  [chat design](docs/superpowers/specs/2026-12-22-little-us-ai-chat-design.md)):
  it sends only the saved profile and recent chat summaries to OpenAI, never
  media, through the Worker with the `OPENAI_API_KEY` Worker secret. Keep the
  two-hour reuse and generation lock, validate output before storing it, never
  log prompts, profiles, or chats, and never enable `LITTLE_US_DEV_REGENERATE`
  in production.
- Do not describe this service as end-to-end encrypted, an original-media backup,
  or guaranteed to remain free.
- Update directly related documentation when behavior or setup changes.
- Do not deploy, change production resources, or rotate secrets without explicit
  user authorization.

## Verification

- For code changes, run the smallest relevant checks and run `pnpm build` and
  `pnpm lint` as appropriate before claiming completion.
- Add focused tests for introduced behavior, particularly authentication,
  size boundaries, upload lifecycle, cleanup, and private Range delivery.
- Validate Cloudflare integrations in a Workers-compatible local environment;
  frontend-only checks are not sufficient.
- Check photo orientation, video audio/playback/seeking, and optimization
  fallbacks on both users' actual phones before production release.
- Documentation-only changes do not require application builds or linting.
- Report which checks ran and any limitations; never claim unrun checks passed.
