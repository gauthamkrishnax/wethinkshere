# WeThinksHere

A private photo and short-video wall for two people. One shared password, no
usernames, no uploader identity. React/Vite frontend, Cloudflare Worker API,
D1 catalogue/sessions, and a private R2 bucket.

See the [approved design](docs/superpowers/specs/2026-12-21-couples-media-wall-design.md)
and [agent guidance](AGENTS.md). Use the palette in [design.md](design.md).

## Local setup

Use Node.js 22.22+ and pnpm. Run these commands from this checkout:

```sh
pnpm install
pnpm auth:setup
pnpm db:local
pnpm dev:worker
```

Password setup prompts without echoing the password and creates a git-ignored
`.dev.vars` with restrictive file permissions. Use 12-256 characters. It refuses
to overwrite an existing file. Never commit or share this file.

Open the localhost URL printed by Wrangler, normally `http://localhost:8787`.
Use `localhost` rather than a LAN IP: browsers treat secure cookies differently
on insecure remote origins. Real-phone testing requires a trusted HTTPS setup.

Wrangler emulates D1 and R2 locally under `.wrangler/`. The all-zero database IDs
in the checked-in configuration are **local placeholders**, not real resources.
Local setup does not create remote resources or deploy anything.

For frontend hot reload, first build and initialize the database as above, then
run these in separate terminals:

```sh
pnpm dev:api
pnpm dev
```

Vite proxies `/api` to the local Worker. The full-stack command `dev:worker`
serves a built frontend; rebuild/restart it after frontend changes.

## Commands

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Vite frontend with an API proxy to localhost:8787 |
| `pnpm dev:api` | Local Worker/D1/R2; requires an existing frontend build |
| `pnpm dev:worker` | Build and serve the full app locally with Wrangler |
| `pnpm auth:setup` | Create the local shared-password verifier interactively |
| `pnpm db:local` | Apply D1 migrations to local storage only |
| `pnpm test` | Run integration/policy tests in the Workers runtime |
| `pnpm check:worker` | Type-check the Worker and its tests |
| `pnpm build` | Check frontend/Worker types and build the frontend |
| `pnpm lint` | Run Oxlint |
| `pnpm deploy:check` | Build and bundle the Worker without deploying |
| `pnpm preview` | Frontend preview only; not a Worker integration environment |

Tests use isolated, emulated D1/R2 and a public test-only password fixture, never
your local password or remote resources.

## Authentication and privacy

- The Worker checks an established PBKDF2-SHA256 verifier with 600,000 iterations
  and a random salt. Only the verifier is stored as a Worker secret.
- Use a Workers plan with sufficient CPU, normally **Workers Paid**. Do not lower
  the hashing cost to fit the Free plan's CPU allowance. Local tests do not
  establish production CPU usage; measure it before release.
- Random opaque sessions have an absolute 30-day lifetime. D1 stores only token
  hashes, not raw tokens.
- The host-only cookie is `Secure`, `HttpOnly`, `SameSite=Strict`, and `Path=/`.
- Logout revokes the current session. A changed verifier automatically
  invalidates sessions issued under the old verifier.
- Login attempts are limited to approximately five per minute per IP per
  Cloudflare location. This is not a strict global attempt cap.
- All API operations, including preview, media `HEAD`, and Range delivery,
  require authentication. Mutations also require a matching Origin.
- Protected responses are `private, no-store`. R2 objects are not public URLs.
- Request observability is disabled in the configuration. Never add logging of
  passwords, tokens, cookies, or private media bodies.

Anyone with the shared password can view, upload, edit captions, and delete.
This is not end-to-end encryption; Cloudflare and the account operator control
the server-side resources. Logout cannot erase already downloaded files.

## Media behavior

### Photos

The browser decodes and orients photos, limits their longest edge to 2,560 pixels
without upscaling, starts at approximately 85% encoder quality, and creates a
480-pixel preview. WebP retains transparency; browsers without WebP encoding can
return PNG. These are starting settings, not a visual-quality guarantee.

JPEG, PNG, and WebP uploads are supported. HEIC/HEIF and AVIF sources are converted
only when the browser can decode them. Unsupported formats fail with conversion
guidance. Source photos over 100 MB or 60 megapixels are rejected for browser
memory safety.

An already small original, or a supported original after a preparation failure,
requires explicit consent. Its original metadata, including location, may remain.
Browser re-encoding is not a forensic metadata-removal guarantee.

### Videos

MP4 and WebM files must be playable on the uploading browser. MP4 container
recognition does not guarantee codec support on another device. Prefer H.264/AAC
MP4 for interoperability; convert MOV/unsupported HEVC before uploading.

Experimental video compression is opt-in. It requires compatible
`captureStream`, canvas capture, and VP8/Opus MediaRecorder support. It processes
clips up to two minutes in real time, at up to a 1,920-pixel longest edge and
30 fps, and proceeds only when an audio track can be captured. Before selection, the
encoded result must decode, retain dimensions/audio and a matching duration, and
support seeking; otherwise explicit original consent is required. It preserves the
displayed aspect ratio/orientation; actual audio/quality must be checked on the
target phones. Silent clips or browsers without confirmable audio capture use
the explicit original-file path instead.

If compression is unsupported, fails, or makes the file larger, the app explains
why and requires consent before uploading a supported original. There is no
silent fallback and no heavyweight FFmpeg/WASM dependency. The selected video
can be played before upload. Source videos over 250 MB are rejected to keep
browser preparation bounded.

### Limits and lifecycle

- Selected uploaded photo: **25,000,000 bytes** maximum.
- Selected uploaded video: **80,000,000 bytes** maximum.
- Each preview/poster: **1,000,000 bytes** maximum.
- Captions: 500 characters maximum.
- One selected media version plus one preview is stored. Local sources are never
  changed or deleted. Keep important originals elsewhere.

The Worker validates lengths, MIME allowlists, and file signatures, then streams
into R2 without buffering whole videos. Signature checks identify supported
containers; they are not full codec decoding or malware scanning.

Only finalized `ready` records are visible. Unique per-attempt object keys and
conditional D1 claims prevent finalization races and ready-file overwrites.
Initiation/finalization retries are idempotent. Explicit cancellation only
deletes pending uploads, never a published memory.
An ambiguous D1 response can report failure even after a write committed.
Recovery preserves attached objects and conditionally revokes an uncommitted
upload claim before deleting anything. Retry before discarding the upload.

Deleting a memory first hides it, then removes its objects. A failed storage
operation leaves a retryable tombstone. Daily cleanup at 03:17 UTC retries
deletions, removes pending uploads older than 24 hours, clears expired sessions,
and sweeps unreferenced objects older than 24 hours. Depending on schedule, stale
data may remain for roughly 48 hours; interrupted late writes may need a later
sweep. R2/D1 are not one atomic transaction.

The wall uses cursor pagination, lazy previews, no video-grid autoplay, and
authenticated single-range video delivery. Unsupported/multiple/unsatisfiable
ranges return 416; valid ranges return 206. `HEAD` returns full object metadata.

## Production setup: operator action required

**Nothing is deployed by local setup.** Do not run these steps until authorized,
and complete real-phone checks first:

1. Authenticate Wrangler to your own Cloudflare account.
2. Create separate production D1/R2 resources, using the names under
   `env.production` in `wrangler.jsonc`; never reuse local/development resources.
3. Replace the production all-zero `database_id` with the actual production D1
   ID. Choose rate-limit namespace IDs unique to this app in your account.
4. Confirm R2 public access is disabled: no public `r2.dev` access and no public
   custom bucket domain. Use the Worker binding, not browser credentials.
5. Apply migrations with
   `pnpm exec wrangler d1 migrations apply DB --env production --remote`.
6. Set the production password verifier without putting a password in shell
   history or a configuration file:
   ```sh
   node scripts/password.mjs --verifier | pnpm exec wrangler secret put PASSWORD_VERIFIER --env production
   ```
   Use `node` directly for this pipeline; package-manager script banners must not
   become part of the secret. This changes a production secret and requires
   explicit operator authorization.
7. Run `pnpm test`, `pnpm build`, `pnpm lint`, then bundle production configuration
   with `pnpm exec wrangler deploy --env production --dry-run`.
8. When authorized, deploy using
   `pnpm exec wrangler deploy --env production` and attach the app's HTTPS domain.
   Keep the frontend and API on the same origin.
9. Verify logged-out access, cookies, sessions, uploads, previews, seeking,
   deletion, scheduled cleanup, and rate limiting on the real deployment.
10. Configure available Cloudflare usage/billing notifications and a suitable
    Workers spending limit. Alerts are not a guaranteed hard spending cap.

### Rotation, recovery, and backups

To rotate the shared password, repeat the authorized secret-setting pipeline
above. Every request compares the current verifier version, invalidating
existing sessions. Both people must unlock again. There is no public recovery
flow; the Cloudflare account operator controls reset.

For cleanup recovery, inspect pending/deleting metadata without exposing media
or credentials. Restore connectivity/bindings and let the next scheduled cleanup
retry, or retry deletion through the authenticated wall. Never bulk-delete R2
objects based on an old catalogue export; ready media must remain protected.

Maintain independent backups outside the repository and outside this live
bucket. An operator can export the catalogue to an encrypted backup location:

```sh
pnpm exec wrangler d1 export DB --env production --remote --output /secure-backups/wethinkshere.sql
```

Use a private S3-compatible backup tool to copy selected media and previews,
retaining catalogue object keys; keep any backup credentials out of source
control. For individual recovery, Wrangler supports `r2 object get` into a
private local destination. Test restoring both the catalogue and its referenced
objects into separate resources before relying on backups. Stored selected
versions cannot recreate originals discarded by browser optimization.

## Release checklist

- [ ] Check orientation/transparency and actual visual quality on representative
      photos from both phones.
- [ ] Check original and optimized video playback, audio, orientation, aspect
      ratio, and seeking on both phones, including cross-device uploads.
- [ ] Verify explicit fallback on a phone without browser video compression.
- [ ] Check local/protected response behavior over trusted HTTPS.
- [ ] Verify production CPU use for password verification and selected plan.
- [ ] Verify public R2 access is disabled and independent backups can be restored.

Do not claim universal codec compatibility, guaranteed free operation,
end-to-end encryption, or original-media backup.
