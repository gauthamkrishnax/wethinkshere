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
`.dev.vars` with restrictive file permissions. Use 5-256 characters. It refuses
to overwrite an existing file. Never commit or share this file.
To set or change the optional local login hint, add a line like
`PASSWORD_HINT="A clue for the two of us"` to `.dev.vars` and restart the Worker.
The hint is visible before login; never put the password in it.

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
| `pnpm push:keys mailto:you@example.com` | Print new VAPID keys for push notifications |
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

- The Worker checks the password with HMAC-SHA256 (Web Crypto) under a random
  256-bit key. The key and expected MAC form the verifier, which stays in Worker
  secrets. The optional
  `PASSWORD_HINT` is also configured as a Worker secret, but the login screen
  displays it publicly. If unset, the screen says “Shared password.”
- This is a deliberately fast check so login fits the Workers Free CPU limit
  (a 600,000-iteration PBKDF2 exceeded it with error 1102). It is not a slow
  password hash: protection relies on the verifier staying secret and on the
  login rate limit. If the verifier ever leaks, a short password can be guessed
  offline quickly, so use a long passphrase and rotate it if the Cloudflare
  account may be compromised.
- Random opaque sessions have an absolute 30-day lifetime. D1 stores only token
  hashes, not raw tokens.
- The host-only cookie is `Secure`, `HttpOnly`, `SameSite=Strict`, and `Path=/`.
- Logout revokes the current session. A changed verifier automatically
  invalidates sessions issued under the old verifier.
- Login attempts are limited to approximately five per minute per IP per
  Cloudflare location. This is not a strict global attempt cap.
- Except for login and the read-only login hint, API operations require
  authentication, including previews, media `HEAD`, and Range delivery.
  State-changing requests require a matching Origin.
- Protected responses are `private, no-store`. R2 objects are not public URLs.
- Request observability is disabled in the configuration. Never add logging of
  passwords, tokens, cookies, or private media bodies.

From the app, anyone with the shared password can view, upload, download, and delete.
This is not end-to-end encryption; Cloudflare and the account operator control
the server-side resources. Logout cannot erase already downloaded files.

## App install and notifications

The site is an installable web app (manifest, icons, and `/sw.js`). On Android,
open it in Chrome and choose **Add to Home screen** or **Install app**. Notifications
are tested for Android Chrome only.

Tap the bell on the wall to turn notifications on for that device. A device is
notified when a photo, video, or note becomes ready, or when a new Little Us chat
is written. It is not notified about its own actions. Several memories collapse
into one updating “N new memories” notification until it is opened or dismissed.

- Push messages contain only the event type and show generic text. They never
  include media, note text, chat lines, or the sender.
- The service worker only shows notifications. It has no fetch handler and caches
  nothing, so private media and the catalogue are never stored offline.
- Subscriptions are tied to the device's session. Logout, session expiry, and
  password rotation stop that device's notifications; turning the bell on again
  after unlocking resumes them. Push services that report a subscription as gone
  cause it to be removed. At most 20 devices can subscribe.
- Push services (Google FCM for Chrome) deliver the encrypted message and see
  only its timing and size.

For local testing, generate keys and append them to the ignored `.dev.vars`:

```sh
node scripts/push-keys.mjs mailto:you@example.com >> .dev.vars
```

Push requires a secure context (`localhost` or trusted HTTPS). Without keys the
bell explains that notifications are not set up and nothing is sent.

## Media behavior

### Little notes

Leave a short note right from the wall's add button. Notes appear as blush-paper
cards among photos and videos, and either of you can read, edit, or delete them.
They are stored as private text in D1, use the same shared-password access as
the wall, and do not have an author name or use R2. Each note can be up to 280
Unicode code points.

### Little Us

Ash and Mr. Nair live on a cherry-red card at the bottom of the wall's first
column, under a memory, cycling randomly through the six hand-animated clips.
On an empty wall the card sits below the add button. Tap it to open
`/little-us`.

The page pins the characters above a WhatsApp-style chat between them, written
by OpenAI. Messages appear one at a time after a typing indicator, and the
characters act out each message with one of the six clips: Kiss (with a hug),
Talk, Laugh, Fight, Sleep, or Sad. Each chat is one of 17 types (flirty,
teasing, fighting, sad, loving, goodnight, good morning, missing you, food
debate, jealous, silly, planning a date, taking care, apology, hype, bored, and
silly argument), picked at random but never the same as the previous chat.

- The first visit asks for a short "About you two" profile (up to 2,000
  characters). No chat is written without one.
- A new chat is written on a visit only when the latest one is more than two
  hours old. Within two hours, both phones see the same chat as an already-read
  thread, with no replay and no new request to OpenAI.
- Every chat is saved. **Past chats** lists them newest first with a one-line
  summary; open one to read it again. The 30 most recent summaries are sent with
  each request so new chats don't repeat old ones.
- Any chat can be deleted from **Past chats** after a confirmation. Deletion is permanent and also
  removes its summary from future requests. Deleting the current chat lets the
  next visit write a new one.
- After a chat finishes, the characters keep looping the last message's
  animation until you open another chat or leave the page.
- New messages make a soft sent sound for Ash and a received sound for
  Mr. Nair. The speaker button on the page shares the wall's sound setting,
  which is off by default.
- Reduced-motion mode shows the whole chat at once with still poses.
- The page stays minimal: the characters on red, the chat bubbles, Past chats,
  and a collapsed "About you two" profile.

**Data and cost.** The profile and recent chat summaries are sent to OpenAI to
write each chat and are subject to OpenAI's data policies; this feature is not
private to Cloudflare. Each new chat is one paid OpenAI request, limited by the
two-hour reuse and a single-writer lock in D1. Errors, timeouts, and invalid
replies show a retry message; nothing is stored and no canned chat is shown.
Logs record only error categories, never the profile, prompts, or chats.

**Setup.** Add these lines to `.dev.vars` (never commit it) and restart the
Worker:

```sh
OPENAI_API_KEY="sk-..."
OPENAI_MODEL="a-model-that-supports-structured-outputs"
```

Use an OpenAI model that supports Chat Completions with JSON-schema structured
outputs. Without both values the page explains that chats are not set up.

**Development regenerate flag.** To try new chats repeatedly while tuning, also
add `LITTLE_US_DEV_REGENERATE="true"` to `.dev.vars`. The page then shows a
small **New chat (dev)** link below the chat that skips the two-hour reuse and writes a new
chat immediately. Forced chats are saved like any other, so you can judge
summaries and repetition, then delete the ones you don't want. With the flag
off, forced requests are rejected with `403`. **Never set this flag in
production:** anyone with the password could trigger unlimited paid generations.

The reusable [character SVG](worker/little-us.svg) is bundled only with the
Worker and served through the authenticated API with `private, no-store`.
The [motion styles](src/components/little-us-motion.css) animate its pose
layers. Do not copy the artwork or reference photos into `public/`.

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

The app generates a poster and lets you preview the video before upload.
Compatible browsers make a smaller copy when a clip exceeds 720p, is above about
2.7 Mbps including audio, or is over the 80 MB upload limit. The copy is at most
720p, targets 2.5 Mbps video plus 128 kbps audio, and uses MP4 when supported or
WebM otherwise. Mediabunny converts the file on your device using the browser's
available codecs. The live preview is muted, but the copy keeps the original
sound. Keep the page open while it gets ready; conversion is limited to
two-minute clips and does not have to take the full length of the clip.
See the [third-party notice](public/third-party-notices.txt) for the video
library's license and source.
Clips already within the size, resolution, and bitrate targets are left alone.
If optimization is unavailable, fails, or does not make the file smaller, a
supported original up to 80 MB can still be selected explicitly; original
metadata may remain. The upload panel explains why the original is offered.
If the original is over the upload limit, trim or convert the clip first.

Microsoft Dev Tunnels have a separate 16 MB request limit. A video under
80 MB can still get HTTP 413 through a tunnel; trim or compress it before
uploading there, or test directly against the local app.

### Limits and lifecycle

The upload form and viewer do not offer caption controls, and the viewer does
not show upload dates. Existing caption metadata and timestamps are retained.

- Selected uploaded photo: **25,000,000 bytes** maximum.
- Selected uploaded video: **80,000,000 bytes** maximum.
- Each preview/poster: **1,000,000 bytes** maximum.
- Optional API caption metadata: 500 characters maximum.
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

The wall loads more memories as you scroll sideways and stops at the end
without repeating them. It uses cursor pagination and lazy previews. Every tile stays
mounted until the wall passes 150 stacks; after that, tiles more than three
screens from view are unmounted, except stacks holding the 40 newest
memories (by upload time, since each page is shuffled) and a focused tile. Private
previews are not cached, so each remount downloads the preview again.
Videos don't autoplay in the grid, and video delivery is authenticated with
single-range requests. The film roll mixes stacks of two and three cards, sized from the
media's aspect ratios without cropping. Gaps stay at 8 px and the strip has
12 px of padding at each end. No card exceeds half the gallery height;
sparse or unusually shaped stacks can leave space below their last card.
Loading more memories appends new stacks without moving existing cards.
To keep later memories discoverable, the wall drifts slowly sideways
and bounces between its ends; touching, scrolling, or keyboard focus pauses it,
and it resumes after three seconds idle. Tiles reveal one after another,
random on-screen tiles briefly show their true colours every second or two, and
opening a memory zooms it from its tile into the viewer. The drift, reveal, spotlight, and open animation are off when the device asks
for reduced motion. Unsupported/multiple/unsatisfiable
ranges return 416; valid ranges return 206. `HEAD` returns full object metadata.

Interaction sounds are off by default. Use the speaker button in the header for a
soft pluck when adding, a pop when opening a card, and a chime after a memory or
note is saved. The choice is stored in this browser. The browser generates the
sounds locally; scrolling, animations, and video controls do not trigger them.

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
5. Set the production password verifier and public login hint together without
   putting the password in shell history or a configuration file:
   ```sh
   node scripts/password.mjs --secrets | pnpm exec wrangler secret bulk --env production
   ```
   Leave the hint blank to remove it and use the generic prompt. Use `node`
   directly for this pipeline so stdout contains only the JSON payload.
   Wrangler updates production Worker secrets; run this only when authorized.
6. To enable GitHub CI/CD, add repository Actions secrets named
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Scope the API token to this
   account and grant only the permissions needed to deploy Workers, apply D1
   migrations, and access the configured R2 bucket. Keep
   `PASSWORD_VERIFIER` and `PASSWORD_HINT` in Cloudflare Worker Secrets; they
   are not needed by GitHub.
   The workflows run checks on pull requests and pushes to `master`; every push
   to `master` automatically validates the production bundle, applies pending
   D1 migrations, and deploys the Worker. There is no manual approval pause.
   Deployments fail before migrations if the production D1 ID is still the
   placeholder. Migrations run before the new Worker version, so keep schema
   changes backward-compatible with the currently deployed code.
7. Once authorized and configured, merge to `master` to deploy. Attach the app's
   HTTPS domain and keep the frontend and API on the same origin.
8. Verify logged-out access, cookies, sessions, uploads, previews, seeking,
   deletion, scheduled cleanup, and rate limiting on the real deployment.
9. To enable Little Us chats, set the OpenAI key and model as production
   Worker secrets (each command prompts for the value):
   ```sh
   pnpm exec wrangler secret put OPENAI_API_KEY --env production
   pnpm exec wrangler secret put OPENAI_MODEL --env production
   ```
   Do not set `LITTLE_US_DEV_REGENERATE` in production. Set an OpenAI usage
   limit for the key.
10. To enable notifications, generate separate production VAPID keys and set
   them as production Worker secrets without printing them:
   ```sh
   node scripts/push-keys.mjs --secrets mailto:you@example.com | pnpm exec wrangler secret bulk --env production
   ```
   The `push_subscriptions` migration is applied by the deploy workflow. Do not
   change these keys casually: existing devices must tap the bell again after
   rotation.
11. Configure available Cloudflare usage/billing notifications and a suitable
   Workers spending limit. Alerts are not a guaranteed hard spending cap.

### Rotation, recovery, and backups

To rotate the shared password and hint together, repeat the authorized bulk
secret pipeline above. A changed verifier invalidates existing sessions, so
both people must unlock again. Changing only `PASSWORD_HINT` does not affect
sessions. There is no public recovery flow; the Cloudflare account operator
controls reset.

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
- [ ] Check original video playback, audio, orientation, aspect ratio, and
      seeking on both phones, including cross-device uploads.
- [ ] Check local/protected response behavior over trusted HTTPS.
- [ ] Verify production CPU use for password verification and selected plan.
- [ ] Verify public R2 access is disabled and independent backups can be restored.
- [ ] Install the app on both Android phones, enable the bell on each, and check
      that a memory or chat on one phone notifies only the other.

Do not claim universal codec compatibility, guaranteed free operation,
end-to-end encryption, or original-media backup.
