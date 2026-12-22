# Shared Wall Notes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add private, editable text notes as paper-style items in the existing couples media wall.

**Architecture:** Persist notes in a dedicated D1 table and expose create, edit, and delete operations through the existing authenticated Worker. Merge notes with ready media in the cursor-paginated catalogue, then render the discriminated wall-item union in the current virtualized gallery. Keep note composition and reading/editing UI separate from the existing photo/video preparation flow.

**Tech Stack:** React 19, TypeScript, Cloudflare Workers, D1, Vitest with `@cloudflare/vitest-plugin`/Miniflare, pnpm, Oxlint.

**Spec:** [docs/superpowers/specs/2026-12-22-shared-wall-notes-design.md](../specs/2026-12-22-shared-wall-notes-design.md)

## Global Constraints

- “Keep the React/Vite frontend and same-origin Cloudflare Worker API.”
- “Use D1 for note text and metadata; R2 remains private and is not used for notes.”
- “Do not expose Cloudflare credentials or add identity tracking.”
- “Do not deploy, alter production resources, or rotate secrets without explicit operator authorization.”
- Notes are at most 280 Unicode code points and cannot be empty or whitespace.
- Retain the gallery's existing 8 px frame gap and 12 px strip-end padding; do not add a fixed viewport gutter.
- Editing must not alter a note's creation timestamp; wall reloads retain the existing shuffle behavior.

---

## File Structure

- `migrations/0002_notes.sql` — note table and catalogue ordering index.
- `shared/media.ts` — `NoteItem`, `WallItem`, and mixed catalogue item types.
- `worker/notes.ts` — note validation, D1 mapping, and authenticated route handlers.
- `worker/media.ts` — merge notes and ready media into one deterministic cursor feed.
- `worker/index.ts` — route authenticated `/api/notes` operations through the existing middleware.
- `tests/worker.test.ts` — Worker API, privacy, validation, and mixed-pagination tests.
- `src/gallery-layout.ts` — adapt the existing row layout to note aspect ratios while retaining media dimensions.
- `src/components/MemoryGallery.tsx` — render note cards as gallery tiles and route activation to the wall.
- `tests/gallery-layout.test.ts` — cover mixed note/media layouts and preserve existing media geometry.
- `src/components/UploadPanel.tsx` — expose a “Write a little note” action without disturbing the media picker/preparation behavior.
- `src/components/NoteComposer.tsx` — create a trimmed note with a Unicode-code-point counter and explicit save/cancel.
- `src/components/NoteViewer.tsx` — read, edit, confirm deletion, and report errors for one note.
- `src/components/Wall.tsx` — coordinate note selection, editor navigation, save refresh, and in-place edit/delete updates.
- `src/App.css` — style a readable blush-paper note tile and the note editor/dialog, preserving current gallery margins and upload spacing.
- `README.md` — document notes, privacy, and the text limit.

## Task 1: Persist Notes and Merge Them into the Wall Feed

**Files:**
- Create: `migrations/0002_notes.sql`
- Create: `worker/notes.ts`
- Modify: `shared/media.ts`
- Modify: `worker/media.ts`
- Modify: `worker/index.ts`
- Test: `tests/worker.test.ts`

**Interfaces:**
- Produces `NoteItem = { kind: 'note'; id: string; text: string; createdAt: number }`.
- Produces `WallItem = MediaItem | NoteItem`; `Catalogue.items` becomes `WallItem[]`.
- `POST /api/notes` accepts `{ text: string }` and returns the saved `NoteItem`.
- `PATCH /api/notes/:id` accepts `{ text: string }` and returns the updated `NoteItem` with unchanged `createdAt`.
- `DELETE /api/notes/:id` returns `{ deleted: true }`.
- Consumes the existing Worker session, origin-check, JSON parsing, response-cache, and D1 test conventions.

- [x] **Step 1: Add failing Worker tests for note creation, validation, and authentication**

Add these cases under `describe('private wall notes', ...)` in `tests/worker.test.ts`. Use the existing `authorized` and `json` helpers. The shared `cookie` is a variable, not a helper; add a nested `beforeEach` that inserts a valid test session and assigns that cookie, following the setup in `describe('private media lifecycle', ...)`. Also add `/api/notes` to the unauthenticated-route table and assert `401` plus `Cache-Control: private, no-store`.

```ts
beforeEach(async () => {
  const token = 'd'.repeat(64)
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('hex')
  const version = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(env.PASSWORD_VERIFIER))).toString('hex')
  await env.DB.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').bind(
    hash, Date.now(), Date.now() + 60_000, version,
  ).run()
  cookie = `__Host-space=${token}`
})
```

```ts
it('trims and stores a note without author identity', async () => {
  const response = await authorized('/api/notes', json({ text: '  Rainy walks with you.  ' }))
  expect(response.status).toBe(201)
  expect(await response.json()).toMatchObject({
    kind: 'note', text: 'Rainy walks with you.', createdAt: expect.any(Number),
  })
  const rows = await env.DB.prepare('SELECT * FROM notes').all<Record<string, unknown>>()
  expect(rows.results).toHaveLength(1)
  expect(Object.keys(rows.results[0])).not.toContain('author')
})

it.each([
  ['', 400],
  ['   \n ', 400],
  ['x'.repeat(281), 400],
])('rejects invalid note text (%s)', async (text, status) => {
  expect((await authorized('/api/notes', json({ text }))).status).toBe(status)
})

it('counts Unicode code points when enforcing the note limit', async () => {
  const text = '💌'.repeat(280)
  const response = await authorized('/api/notes', json({ text }))
  expect(response.status).toBe(201)
  expect((await response.json()).text).toBe(text)
})
```

- [x] **Step 2: Run the focused tests and verify the expected failures**

Run: `pnpm test tests/worker.test.ts`

Expected: note API tests fail because `/api/notes` and the `notes` table do not exist; existing tests continue to execute.

- [x] **Step 3: Add the D1 table and shared note types**

Create `migrations/0002_notes.sql`:

```sql
CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 280 AND length(trim(text)) > 0),
  created_at INTEGER NOT NULL
);
CREATE INDEX notes_wall ON notes(created_at DESC, id DESC);
```

In `shared/media.ts`, add:

```ts
export interface NoteItem {
  kind: 'note'
  id: string
  text: string
  createdAt: number
}

export type WallItem = MediaItem | NoteItem
```

Change `Catalogue.items` from `MediaItem[]` to `WallItem[]`. Keep `MediaItem` unchanged.

- [x] **Step 4: Implement note routes with shared validation**

In `worker/notes.ts`, implement a `noteText(value: unknown): string` validator that requires a string, trims it, counts code points with `Array.from(text).length`, and throws `HttpError(400, ...)` for empty or over-280 text. Add `notesRoute(request, env): Promise<Response>` for `POST /api/notes` and `PATCH|DELETE /api/notes/:id`. Generate IDs with `crypto.randomUUID()`. Map D1 rows to `NoteItem`; preserve the existing `created_at` on PATCH. Return `404` for a missing ID and explicit `400` validation errors. The top-level Worker already authenticates API requests and checks Origin on mutations; route notes through that same path rather than adding separate auth.

In `worker/index.ts`, route `/api/notes` and `/api/notes/:id` to `notesRoute` after `requireSession` and the existing state-changing Origin check.

- [x] **Step 5: Add failing mixed-feed pagination tests**

Add a test that inserts note and ready-media rows with tied creation timestamps, requests small catalogue pages, and verifies no item is omitted or duplicated. Include a note and media row with the same UUID in the fixture so the cursor tie-breaker is tested rather than assumed.

```ts
expect(allItems.map(item => `${item.kind}:${item.id}`)).toEqual([
  'note:shared-id', 'photo:shared-id', 'note:older-note',
])
expect(new Set(allItems.map(item => `${item.kind}:${item.id}`)).size).toBe(allItems.length)
```

Create valid media fixtures with both R2 objects and `state = 'ready'`; create note fixtures in `notes`. Fetch each page using its returned `nextCursor` until it is `null`.

- [x] **Step 6: Run the mixed-feed test to verify it exposes current behavior**

Run: `pnpm test tests/worker.test.ts`

Expected: note insertion or catalogue assertions fail before feed integration; no test should fail due to malformed fixtures.

- [x] **Step 7: Merge ready media and notes under one deterministic cursor**

In `worker/media.ts`, update `catalogue` to return both ready media and notes. Define the global descending order as `(created_at, id, source)` where source is `note` or `media`; encode all three cursor values. Compare timestamp, then ID, then source consistently in SQL and the merge. Fetch at most `limit + 1` qualifying rows from each source, merge and sort those bounded results, return the first `limit`, and set the next cursor from the last returned item only when another row exists. Never include pending or deleting media. Accept the existing two-value media cursor as a legacy cursor interpreted as source `media`, so a previously open client can continue one page.

Map media through the existing `item(row)` function and notes through the new note row mapper. Keep the current `limit` validation and catalogue cache policy unchanged.

- [x] **Step 8: Run Worker tests and verify note API, privacy, and pagination**

Run: `pnpm test tests/worker.test.ts`

Expected: all Worker tests pass; unauthenticated requests are `401`, invalid text is `400`, and the mixed pages preserve the specified total order.

## Task 2: Lay Out Notes as Gallery Tiles

**Files:**
- Modify: `src/gallery-layout.ts`
- Modify: `src/components/MemoryGallery.tsx`
- Test: `tests/gallery-layout.test.ts`

**Interfaces:**
- Consumes `WallItem` from Task 1.
- `galleryPages(items: WallItem[], size: GallerySize): GalleryPage[] | undefined` continues returning rows of `WallItem`.
- Note layout uses a fixed `4:5` aspect ratio; media uses its actual width and height.

- [x] **Step 1: Add a failing mixed-layout test**

Add a note fixture and mix it with landscape and portrait media:

```ts
const note: NoteItem = { kind: 'note', id: 'note-1', text: 'Our rainy walk', createdAt: 1 }
const items: WallItem[] = [photo('wide', 1600, 900), note, photo('tall', 600, 1200)]
const pages = galleryPages(items, { width: 390, height: 600, gap: 8 }) ?? []

expect(pages.flatMap(page => page.rows).flatMap(row => row.items)).toEqual(items)
for (const row of pages.flatMap(page => page.rows)) {
  const columns = row.columns.split(' ').map(Number)
  row.items.forEach((item, index) => {
    const ratio = item.kind === 'note' ? 4 / 5 : item.width / item.height
    expect(columns[index] / row.height).toBeCloseTo(ratio)
  })
}
```

- [x] **Step 2: Run the focused layout test and verify it fails**

Run: `pnpm test tests/gallery-layout.test.ts`

Expected: TypeScript/test fixture or layout handling fails because notes are not yet part of the gallery input contract.

- [x] **Step 3: Teach the layout engine the note aspect ratio**

Change `galleryPages` to accept `WallItem[]`. In its layout projection, use `width: 4, height: 5` for `kind === 'note'`; use the existing dimensions and `|| 1` safeguards for media. Preserve original `WallItem` references in each track and retain the current row stretching and page grouping.

- [x] **Step 4: Render notes through the existing tile path**

Update `MemoryGallery` props, page spans, and tile renderer to accept `WallItem`. Keep the existing media button, preview observer, playback badge, and click behavior unchanged. For `kind === 'note'`, render a keyboard-accessible button with an excerpt inside a paper-style card and call `onOpen(note)`. Do not create image URLs, lazy-image observers, or media badges for notes.

- [x] **Step 5: Run the layout and motion tests**

Run: `pnpm test tests/gallery-layout.test.ts tests/gallery-motion.test.ts`

Expected: the mixed note/media assertions pass; existing page-height, media aspect-ratio, virtualization, and drift tests remain green.

## Task 3: Add, Read, Edit, and Delete Notes in the UI

**Files:**
- Create: `src/components/NoteComposer.tsx`
- Create: `src/components/NoteViewer.tsx`
- Modify: `src/components/UploadPanel.tsx`
- Modify: `src/components/Wall.tsx`
- Modify: `src/App.css`

**Interfaces:**
- Consumes `NoteItem` and `WallItem` from `shared/media.ts`.
- `NoteComposer` receives `onSaved(note: NoteItem): void` and `onBack(): void`.
- `NoteViewer` receives `note: NoteItem`, `onClose(): void`, `onUpdated(note: NoteItem): void`, and `onDeleted(): void`.
- `UploadPanel` receives `onWriteNote(): void` without changing the existing media upload props or behavior.

- [x] **Step 1: Add the note entry action without changing media selection**

In `UploadPanel`, add a secondary “Write a little note” button alongside the initial file picker. Invoke `onWriteNote` without starting media preparation. Do not remove the file picker, change its accepted formats, or alter the explicit original-upload consent flow.

- [x] **Step 2: Create the note composer with Unicode-aware validation**

Create `NoteComposer.tsx` with one controlled textarea. Derive the remaining count with `280 - Array.from(text).length`; disable Save for trimmed-empty text, over-limit text, or an active request. On submit call `api<NoteItem>('/api/notes', sendJson('POST', { text }))`. Show request errors with `role="alert"`, keep the draft after failure, and call `onSaved` only after a successful response. Provide explicit Back and Save buttons.

- [x] **Step 3: Create a readable note dialog with edit and delete**

Create `NoteViewer.tsx` using a native `<dialog>` opened with `showModal()`. Read mode displays the entire note and Edit/Delete/Close actions. Edit mode initializes a separate draft from the note, uses the same Unicode limit and trimmed-empty validation as the composer, and calls `PATCH /api/notes/:id`. On success call `onUpdated` with the returned note; on failure retain the original note and draft. Confirm deletion before calling `DELETE /api/notes/:id`; call `onDeleted` only after success. Prevent double submission while a request is active and render explicit errors.

- [x] **Step 4: Wire note navigation into `Wall`**

Add `showNoteComposer` and `selectedNote` state. When `UploadPanel` invokes `onWriteNote`, close the media panel and show the composer. Back hides the composer and reopens the media panel. On save, close the composer, show the existing success status, and call `refresh()` so the server returns the saved note in the proper feed order. Pass media selections to the existing `Viewer` and note selections to `NoteViewer`. For an edit, replace that note by ID in every loaded batch without changing its order; for delete, remove that note from the loaded batches after the API succeeds.

- [x] **Step 5: Add note styling without altering gallery geometry**

In `App.css`, style note cards with the existing blush and cream palette, readable dark text, rounded corners, and an excerpt clamp. Add responsive editor/dialog rules and visible focus styles. Do not alter `.gallery-viewport` margins, `--gallery-gap`, `.prepared-preview`, or `.compression-status`.

- [x] **Step 6: Run build and lint to catch UI type and stylesheet errors**

Run: `pnpm build && pnpm lint`

Expected: frontend and Worker type checks, Vite build, and Oxlint pass. The existing Mediabunny chunk-size warning may remain.

## Task 4: Document and Verify the Complete Feature

**Files:**
- Modify: `README.md`
- Test: `tests/worker.test.ts`, `tests/gallery-layout.test.ts`

- [x] **Step 1: Document note behavior and privacy**

Add a short README subsection stating that notes are private D1 text under the shared-password model, either person can edit/delete them, they have no author identity, and each note is limited to 280 Unicode code points. State that notes do not use R2.

- [x] **Step 2: Run the complete automated test suite**

Run: `pnpm test`

Expected: all Worker, media, brand, layout, and motion tests pass in the existing Workers-compatible runner.

- [x] **Step 3: Run the complete required checks**

Run: `pnpm build && pnpm lint && git diff --check`

Expected: frontend and Worker type checks, Vite build, Oxlint, and whitespace validation pass. Record any existing Vite chunk-size warning rather than changing unrelated build configuration.

- [ ] **Step 4: Manually verify the local authenticated flow**

Run the app with local D1/R2 using `pnpm dev:worker` after `pnpm db:local`. In a browser, verify: open `+`; switch between note writing and media picking; save a 280-code-point note; reject 281 code points and whitespace-only text; read the full note; edit it and verify its current tile position stays fixed; cancel deletion; confirm deletion; log out and verify the API no longer returns the note. Repeat the gallery check at mobile and desktop widths with reduced motion both enabled and disabled.

Expected: note CRUD succeeds only while authenticated, page reload shows persisted content, and photos/videos retain their current display, drift, spacing, and upload behavior.

## Execution Notes

- Preserve unrelated existing worktree changes. The current checkout has local gallery-spacing and design-spec edits; review `git status` before each staging operation.
- Do not deploy or alter production Cloudflare resources.
- Run the current full test/build/lint gates before declaring the feature complete.
- Keep commits limited to the notes feature; do not include unrelated pre-existing hunks.
