# Phase 1: Private couples media wall

Date: 2026-12-21
Status: Implemented locally; production deployment and real-phone acceptance pending.

## Goal

Build a private photo and short-video wall for two people, hosted entirely on
Cloudflare. Use one shared password without usernames, individual accounts, or
tracking who uploaded each item.

Keep the existing React, TypeScript, and Vite frontend. This document records the
approved architecture, implementation sequence, and acceptance criteria. The
user subsequently authorized implementation, not production deployment.

## Scope

Include:

- Shared-password login, persistent sessions, and logout.
- Private photo and short-video uploads to R2.
- Browser-side photo optimization and optional video optimization.
- A mobile-first wall, full-screen viewer, captions, and deletion.
- Clear upload progress, cancellation, retry, and errors.

Exclude:

- Individual accounts, registration, and password recovery emails.
- Albums, comments, reactions, and public sharing links.
- AI features, server-side transcoding, and Cloudflare Stream.
- Guaranteed support for every phone media format.
- Resumable or multipart uploads for large videos.
- An archival backup service for original media.

## Architecture

```text
Browser: React app
    |
    v
Cloudflare Worker
    |-- Static Assets: built frontend
    |-- D1: sessions and media metadata
    |-- Private R2 bucket: media, thumbnails, and posters
    `-- Worker Secrets: password verifier
```

Use one deployment and one origin for the frontend and API. Worker bindings
provide access to D1 and R2; the browser receives no Cloudflare credentials.
Disable the R2 public development URL and do not attach a public bucket domain.

The static application shell may be public. The catalogue and every media
operation require server-side session validation.

### Alternatives considered

1. **Worker + D1 + R2, selected:** a small additional database makes session
   revocation, stable catalogue ordering, and upload lifecycle management explicit.
2. **Worker + R2 only:** fewer services, but catalogue indexing and session
   lifecycle become less convenient and more tightly coupled to object storage.
3. **Cloudflare Access:** managed authentication is attractive, but is a poorer
   fit for the requested single shared-password experience.

## Shared-password authentication

- Present one password field. There are no usernames or identity records.
- Verify the password in the Worker with HMAC-SHA256 under a random secret key,
  using Web Crypto. A 600,000-iteration PBKDF2 exceeded the Workers Free CPU
  limit in production, so the operator chose a fast keyed check that relies on
  verifier secrecy and login rate limiting rather than slow hashing.
- Store the password verifier in a Worker secret, never in the frontend,
  source control, or ordinary configuration. Configure any login hint
  separately as a Worker secret so it can be updated with the verifier.
  The login screen displays the hint before authentication; it must not contain
  the password. An unset hint uses a generic password prompt.
- Generate a cryptographically random opaque session token after successful
  login. Store only its hash, expiry, and authentication version in D1.
- Set a host-only cookie with `Secure`, `HttpOnly`, `SameSite=Strict`, and
  `Path=/`. Do not store authentication tokens in local storage.
- Sessions have an absolute lifetime of 30 days.
- Logout removes the current session and clears its cookie.
- Password rotation updates the verifier and authentication version. Every
  authenticated request checks the active version, invalidating older sessions.
- Rate-limit login attempts server-side. Document the selected Cloudflare rate
  limiter's scope rather than assuming it provides an exact global attempt cap.
- Validate same-origin requests for state-changing endpoints and reject
  unexpected content types.
- Return clear authentication errors without exposing internal details.
- Never log passwords, session tokens, cookies, or private media bodies.

Anyone with the shared password has the same access, including upload and delete.
There is deliberately no reliable attribution to either person.

## Browser-side media preparation

### Photos

1. Decode supported image formats and preserve the intended orientation.
2. Resize to a maximum 2,560-pixel longest edge, without upscaling.
3. Encode as WebP or JPEG, initially targeting approximately 85% encoder quality.
4. Preserve transparency by choosing a suitable output format.
5. Generate a separate thumbnail of approximately 480 pixels on its longest edge.
6. Retain a compatible original when re-encoding does not help, with explicit
   consent to upload it. Keep file sizes out of the default upload preview.

Encoder quality values are starting settings, not a promise of perceptual
quality. Check real photos visually before settling the settings.

Show an actionable error for formats the browser cannot decode, including HEIC
on unsupported browsers. Do not silently upload a file that cannot be displayed.
Re-encoding should omit original metadata where possible; original-file
fallbacks can retain metadata such as location, so explain that distinction.

### Short videos

- Generate a poster image in the browser when decoding is supported.
- When a clip exceeds 720p, is above approximately 2.7 Mbps including audio, or
  exceeds the 80 MB upload limit, attempt browser-side optimization when supported.
  Limit output to 1,280 pixels on the longest edge, target 2.5 Mbps video plus
  128 kbps audio, and prefer MP4 (H.264/AAC) with WebM as the fallback.
- Preserve aspect ratio, orientation, and audio; verify output playback and
  seeking before upload.
- Use Mediabunny with the browser's available codecs to convert using source
  timestamps, rather than recording the clip during playback. Do not copy
  descriptive file metadata into the converted copy.
- Show a muted live canvas preview and elapsed-time progress during compression,
  allow cancellation, and explain that the page must remain open. Compression is
  limited to two-minute clips.
- Keep clips already within size, resolution, and bitrate targets unchanged.
- For an original within the limit, use a clearly labeled Add original action
  and disclose that original metadata can remain.
- If optimization fails or does not reduce size, an original within the limit
  still requires explicit consent; an optimization failure must not silently
  become a successful original upload.
- If the browser cannot play the original format, explain that the user needs to
  convert it before upload; an R2 upload does not make an unsupported codec play.

Browser video optimization is progressive enhancement, not a dependency for
using the wall. Do not initially bundle a heavyweight FFmpeg/WASM pipeline.
Determine the supported format and codec allowlist using both users' actual
devices before enabling production video uploads.

### Storage policy

Store the selected media version and its thumbnail or poster in R2, not both
the optimized media and its original. Local preparation must never modify or
delete the user's source file.

This trades archival preservation for simplicity and lower storage use. Keep
important originals separately. R2 privacy and Cloudflare hosting do not provide
end-to-end encryption or an independent backup.

## Upload flow

Use authenticated same-origin uploads streamed through the Worker into R2.
This keeps phase 1 free of browser-to-R2 CORS configuration and S3 signing
credentials.

Maximum size of the selected uploaded media:

| Media | Limit |
| --- | --- |
| Photo | 25 MB, or 25,000,000 bytes |
| Video | 80 MB, or 80,000,000 bytes |

These are application limits below the documented 100 MB request-body limit for
Free and Pro domains. Upload files separately rather than combining a batch in
one request. Impose separate small thumbnail/poster limits during implementation.

1. Authenticate a request to create a pending media record.
2. Generate opaque media IDs and object keys on the server. Never use a supplied
   filename as an unrestricted object path.
3. Prepare the selected media and its preview in the browser.
4. Stream each object through an authenticated Worker endpoint.
5. Enforce size limits and validate allowed file signatures as well as declared
   MIME types. Reject active formats such as HTML and SVG.
6. Keep bounded validation buffers; never load the full video into Worker memory.
7. Finalize only after the required media and preview objects exist and pass
   validation.
8. Change the catalogue record from pending to ready.

Browser dimensions and duration are display metadata, not trusted evidence that
an upload is safe. MIME and signature checks also do not replace codec
compatibility testing.

Only ready records appear in the wall. Upload/finalization retries must not
create duplicate visible records. Reject overwrites of finalized media.
Define explicit conflict behavior for upload/finalize/delete races.

Cancellation and failures should attempt immediate cleanup. A daily scheduled
cleanup retries removal of pending uploads older than 24 hours. R2 and D1 changes
are not one atomic transaction, so reconciliation must be safe to repeat and must
not delete ready media.

For deletion, mark the record as deleting, deny subsequent media reads, remove
the associated objects, then remove the record. Retry partially completed
deletions through the same cleanup process.

## Data model

### Sessions

- Session token hash.
- Creation and expiry timestamps.
- Authentication version.

No person, email address, or uploader identity is stored.

### Media

- Server-generated media ID.
- Media and thumbnail/poster object keys.
- Media kind and validated content type.
- Selected filename for display only.
- Actual stored byte size.
- Width, height, and video duration when available.
- Creation timestamp.
- Optional caption.
- Lifecycle state: pending, ready, or deleting.

Index the catalogue for stable newest-first pagination using timestamp plus ID.
The R2 bucket holds binary objects; D1 is the source of truth for visible items.

## API responsibilities

Exact route names can follow repository conventions during implementation.

| Operation | Responsibility |
| --- | --- |
| Login | Check password, apply attempt limits, issue session |
| Login hint | Return only the optional public hint, without caching |
| Session check | Return authenticated state without exposing token |
| Logout | Revoke current session and expire cookie |
| List media | Return a cursor-paginated catalogue of ready items |
| Start upload | Validate metadata and allocate pending media ID |
| Upload object | Validate and stream media or preview into R2 |
| Finalize upload | Verify required objects and publish the item |
| Read media | Authenticate and stream a ready object's contents |
| Delete media | Hide item and remove associated objects reliably |

Use consistent error responses and appropriate HTTP status codes. Display
authentication, validation, compatibility, network, and service errors distinctly
in the UI. Do not turn failed operations into success-shaped responses.

## Private delivery and wall experience

- The mobile-first grid shuffles each loaded batch for display, keeping the
  existing display order stable while browsing. The API still paginates newest
  first.
- Horizontal infinite scrolling until the cursor is exhausted, with
  virtualized tiles, lazy thumbnails, and retry in place on failure. The film
  roll mixes stacks of two and three cards with uniform gaps. Photos and
  videos keep their aspect ratios without cropping, and every card fits
  within half the gallery height. Sparse or unusually shaped stacks can
  leave space below their last card. New pages append without moving
  existing cards. The strip has a small inset at its two ends, with no
  fixed side gutters while it scrolls.
- A slow automatic drift that bounces between the ends, waits at the end while
  more memories load, pauses on touch, scroll, or keyboard focus, and resumes
  after three idle seconds. It stays paused while the viewer or upload panel is
  open.
- Light motion: staggered first reveal, a
  frequent true-colour spotlight on a random visible tile, and a zoom from the
  tile into the viewer and back. Reduced-motion preferences disable
  all movement.
- Optional interaction sounds are off by default and remembered in the browser.
  Add, open, and successful saves have short cues generated locally. Scrolling,
  animations, and video controls do not trigger sounds.
- Full-screen photos and tap-to-play videos.
- No autoplaying full videos throughout the wall.
- The upload form and viewer omit caption controls, and the viewer omits upload
  dates. Optional caption metadata remains supported by the API.
- Explicit delete confirmation.
- Upload progress, preparation state, cancellation, and retry.
- Clear empty, loading, expired-session, and failure states.

Serve originals and previews through authenticated Worker routes. A known media
ID or object key never substitutes for authentication.

Implement `GET` and `HEAD` behavior and HTTP Range responses for video playback,
including correct partial-content and unsatisfiable-range handling. Stream R2
responses instead of buffering them.

Use private, non-shared cache policy for protected responses; default to
`Cache-Control: private, no-store` in phase 1. Do not place protected media in a
public CDN cache, Cache API, or service-worker offline cache. Logout cannot erase
files a user has already downloaded.

## Implementation sequence

### 1. Cloudflare foundation

- Add deployment tooling and Worker configuration compatible with the existing
  Vite app.
- Bind a private R2 bucket and a D1 database.
- Define D1 migrations and separate local/development and production resources.
- Configure local secrets without committing them.
- Confirm routing keeps API and media requests out of SPA fallback handling.

### 2. Authentication

- Implement the password screen, session middleware, logout, and expiry.
- Add password rotation/version checks and login rate limiting.
- Verify cookie, origin-checking, and error behavior.

### 3. Media pipeline

- Implement photo preparation and preview generation.
- Validate video browser capabilities on the target phones.
- Add optional video optimization and explicit fallback behavior.
- Implement streamed uploads, validation, finalization, and cleanup.

### 4. Wall and viewer

- Implement paginated listing, grid thumbnails, and full-screen viewing.
- Add private video playback with seeking.
- Add captions, deletion, progress, and failure states.

### 5. Production readiness

- Run focused automated checks and real-device acceptance tests.
- Deploy production bindings and secrets.
- Configure available usage/billing notifications; do not describe alerts as a
  guaranteed hard spending cap.
- Document password rotation, cleanup recovery, D1 export/recovery, and separate
  media-backup procedures.
- Update the project README with local setup and deployment instructions.

## Verification and acceptance criteria

### Access control

- Logged-out clients cannot list, upload, finalize, delete, or retrieve media,
  including previews, `HEAD`, and Range requests.
- A known URL or object key does not bypass authentication.
- Tampered, expired, logged-out, and old-version sessions fail.
- Password rotation invalidates sessions on both devices.
- Cross-origin state-changing requests are rejected.
- Repeated failed logins trigger the configured rate limiter.

### Upload lifecycle

- Over-limit uploads and unsupported files are rejected server-side.
- Test size boundaries at exactly the limit and one byte over.
- MIME declarations alone cannot bypass the supported-file policy.
- Incomplete uploads never appear as ready wall items.
- Retry does not duplicate items or overwrite finalized media.
- Cancellation, failed finalization, and partial deletion are recoverable.
- Cleanup is repeatable and leaves ready items untouched.

### Media and browser behavior

- Representative portrait/landscape photos have correct orientation and useful
  thumbnail quality.
- Transparent images retain transparency where appropriate.
- The UI reports actual input/output sizes and avoids unnecessary upscaling.
- Unsupported photo/video formats produce actionable feedback.
- Optimized video keeps audio, orientation, and aspect ratio.
- Unsupported video optimization offers an explicit supported-original fallback.
- Both users' phones can upload, browse, play, and seek supported videos.
- Unauthenticated requests are not served from shared or application caches.

### Project checks

- Use the existing `pnpm build` and `pnpm lint` commands.
- Add focused tests for introduced authentication, validation, lifecycle, and
  Range behavior using tooling appropriate to the Worker runtime.
- Test Worker/D1/R2 integration locally before production deployment.

Documentation-only planning does not require running application checks.

## Operational notes

Costs depend on stored media volume, R2 operations, Worker usage, and D1 usage.
Do not promise that the application will remain free. Browser thumbnails and
paginated listing reduce transferred data and unnecessary reads.

The shared password establishes access, not identity. Anyone who learns it can
access the entire space until it is rotated. There is no public recovery flow;
the Cloudflare account operator resets the secret when necessary.

## References

- [R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)
- [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [R2 presigned URLs, deferred alternative](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)

Cloudflare documentation was consulted during planning. Recheck relevant limits
and runtime support during implementation.
