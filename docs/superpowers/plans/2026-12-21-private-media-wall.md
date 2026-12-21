# Private Media Wall Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver a locally testable shared-password photo/video wall without deploying production resources.

**Architecture:** Keep React/Vite and add a same-origin Cloudflare Worker. D1 owns sessions and media lifecycle; private R2 holds immutable media objects and previews. Browser preparation creates the selected upload version.

**Tech Stack:** React, TypeScript, Vite, pnpm, Wrangler, D1, R2, Vitest's Workers integration, Web Crypto, and established PBKDF2 from `@noble/hashes`.

**Spec:** [Approved design](../specs/2026-12-21-couples-media-wall-design.md)

## Global Constraints

- Sessions have an absolute lifetime of 30 days.
- Photo: 25 MB, or 25,000,000 bytes.
- Video: 80 MB, or 80,000,000 bytes.
- Only ready records appear in the wall.
- Default protected responses to `Cache-Control: private, no-store`.
- No production deployment, resource creation, or secret rotation.
- Retain one selected media version and its preview, not two versions.
- Never silently fall back from failed optimization to original upload.
- Use the red/off-white/charcoal palette in the root design notes.

## File responsibilities and interfaces

- `shared/media.ts`: catalogue types, allowed formats, byte limits, resize bounds.
- `worker/index.ts`: routing, origin enforcement, public asset dispatch, errors.
- `worker/auth.ts`: verifier validation, password checks, opaque sessions/cookies.
- `worker/http.ts`: explicit HTTP errors and bounded JSON parsing.
- `worker/media.ts`: pending/ready/deleting transitions and catalogue mutations.
- `worker/objects.ts`: signature checks, bounded streaming, private Range delivery.
- `worker/cleanup.ts`: expired uploads/sessions, deletions, orphan reconciliation.
- `worker/env.ts`: typed bindings and database rows.
- `migrations/0001_initial.sql`: sessions and media schema/indexes.
- `scripts/password.mjs`: hidden password prompt and local verifier setup.
- `src/api.ts`: typed fetch errors and abortable XHR upload progress.
- `src/media.ts`: browser photo resize, video poster, preparation outcomes.
- `src/components/UploadPanel.tsx`: explicit preparation/fallback/retry states.
- `src/components/Wall.tsx`: paginated grid, viewer, caption/deletion actions.
- `src/App.tsx`: session bootstrap, login, logout, expiration handling.
- `src/App.css`, `src/index.css`: responsive accessible presentation.
- `tests/worker.test.ts`: real Worker/D1/R2 authentication/lifecycle integration.
- `tests/media.test.ts`: browser-independent resize/validation contracts.
- `wrangler.jsonc`, `vitest.config.ts`, `tsconfig.worker.json`: runtime tooling.

## Task 1: Foundation and authentication

**Interfaces:** Worker `fetch(request: Request, env: Env): Promise<Response>`.
`requireSession(request: Request, env: Env): Promise<void>` protects all media
operations. `HttpError(status: number, message: string)` yields JSON errors.

- [x] Add dependencies and scripts for Worker dev, migrations, tests, and checks.
- [x] Configure Workers Static Assets, D1, private R2, and login rate limiting.
  Leave production database ID unset; document creating it only with authorization.
- [x] Write and run failing integration tests for unauthorized API/media/HEAD,
  forbidden cross-origin login, valid login, logout, expiry, rotation, and limits.
  Representative assertion:
  ```ts
  const response = await SELF.fetch('https://example.com/api/media')
  expect(response.status).toBe(401)
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  ```
- [x] Implement PBKDF2 verification, hashed random sessions, strict cookies,
  bounded request parsing, origin checks, and explicit error responses.
- [x] Run `pnpm test` and `pnpm build` to confirm the auth slice.

## Task 2: Private media lifecycle

**Interfaces:** `MediaItem` exposes ID, kind, MIME, size, dimensions, optional
duration, creation time, caption, and authenticated media/preview URLs.
`PreparedMedia` contains selected Blob, preview Blob, and validated metadata.

- [x] Add failing tests for MIME/signature mismatch, size boundaries, missing
  previews, idempotent finalization, overwrite prevention, pagination, deletion,
  stale cleanup, and private Range behavior.
  ```ts
  const response = await authenticated(`/api/media/${id}/file`, {
    headers: { Range: 'bytes=0-3' },
  })
  expect(response.status).toBe(206)
  expect(response.headers.get('Content-Range')).toBe(`bytes 0-3/${size}`)
  ```
- [x] Use server-generated media/object keys and per-record conditional upload
  claims. Upload attempts use unique keys; only the claimed pending record may
  attach them. Finalization requires no active claim and both validated objects.
- [x] Stream bodies into R2 through known-length streams with byte counting.
  Reject missing/incorrect lengths and active formats before publishing.
- [x] Implement stable timestamp/ID cursors, caption editing, tombstoned deletion,
  authenticated GET/HEAD, single-range 206/416 responses, and no-store headers.
- [x] Reconcile stale pending/deleting records and old unreferenced R2 objects.
  Never delete a ready record/object based on a stale catalogue snapshot.
- [x] Run `pnpm test` in the Workers runtime.

## Task 3: Browser preparation and wall

**Interfaces:** `prepareMedia(file: File, signal: AbortSignal)` returns a
preparation outcome; unsupported video optimization requires original consent.
`api<T>(path, init)` rejects actionable `ApiError` values.

- [x] Add failing tests for aspect-ratio-preserving resize bounds, no upscaling,
  source/output selection, and unsupported-video fallback decisions.
- [x] Implement browser photo decoding/resizing, transparency-preserving encoding,
  previews, bounded decode dimensions, cancellation, and source/output reporting.
- [x] Gate optional video compression on supported browser capture/recording and
  codec capabilities, preserve audio, and require explicit original fallback.
- [x] Build login/session states and a responsive wall with lazy previews,
  pagination, keyboard-accessible native-dialog viewer, and confirmed deletion.
- [x] Build upload preparation, explicit original consent, XHR progress,
  cancellation, retry with retained media ID, and meaningful error UI.
- [x] Run `pnpm test`, `pnpm build`, and `pnpm lint`.

## Task 4: Verification and operator documentation

- [x] Document local password setup, migrations, full-stack dev, production
  configuration, password rotation, cleanup, costs, and independent backups.
- [x] Update root agent guidance to describe implemented commands accurately.
- [x] Run fresh `pnpm test`, `pnpm build`, `pnpm lint`, and Worker dry-run.
- [x] Start the local Worker, confirm responsiveness, exercise the browser UI
  and real upload/view/delete flow, then stop temporary processes.
- [x] Report actual results and remaining phone-specific codec/quality checks.
  Do not claim production readiness without both target-phone checks.
