# Shared Wall Notes Design

Date: 2026-12-22
Status: Approved.

## Goal

Let either person leave a short text note among the shared wall's photos and
videos. Notes use the existing shared-password access model, have no author
identity, and are stored as text in D1.

## Scope

Include:

- Create, read, edit, and delete notes from the existing wall experience.
- Notes appear as blush-paper tiles interspersed with photos and videos.
- A note tile shows a short excerpt; opening it shows the full text and actions.
- Notes are at most 280 Unicode code points and cannot be empty or whitespace.
- Either authenticated partner can edit or delete any note.

Exclude:

- Authors, reactions, comments, titles, color options, scheduling, and reminders.
- R2 objects or media preparation for notes.
- Accounts, identities, or per-person permissions.

## User experience

- The existing `+` action opens the add panel. Keep the photo/video picker and
  add a clearly visible “Write a little note” action in that panel.
- The note editor contains one required text field, a 280-character counter,
  “Save to our wall”, and a way to return to the photo/video picker.
- Saving a note closes the add panel, announces success, and refreshes the wall.
- A note is a tile in the same horizontally drifting gallery. Its width can
  adapt to keep the two continuous rows closer in length without changing
  photo aspect ratios or adding gaps between tiles. It uses the existing
  8 px frame gap and 12 px strip-end padding.
- The card uses the gallery photo tint's deep cherry shadow for its background
  and warm pink highlight for its excerpt text. Activating it opens an accessible
  dialog with the full text and Edit, Delete, and Close actions.
- Editing starts with the existing text. Save and Cancel are explicit. A
  successful edit updates that card in place without changing its creation
  timestamp or reordering the current wall session. The wall retains its
  existing behavior of shuffling items on reload.
- Deletion requires confirmation and reports failures without removing the
  card optimistically.
- Use concise, warm interface copy, while keeping validation and service errors
  specific enough to act on.

## Data model and ordering

- Add a `notes` D1 table in a new migration. Store a server-generated UUID,
  trimmed text, and immutable creation timestamp. Enforce the text limit and
  non-empty constraint at the API boundary and in the database where practical.
- Do not add a person, author, session, or uploader field.
- Extend the shared wall item type to a discriminated union of media and note.
  Keep the existing media fields and behavior unchanged. A note carries its ID,
  text, and creation timestamp; its gallery dimensions are presentation
  metadata, not trusted user input.
- The existing cursor-paginated catalogue returns ready media and notes in one
  deterministic newest-first order before the client shuffles each loaded
  batch. Include a stable tie-breaker that remains unique across both tables.
  Only finalized media and saved notes are visible.
- Editing does not alter the creation timestamp. A later reload may still
  reshuffle the card according to the wall's established behavior.

## API and privacy

- `POST /api/notes` accepts `{ text }`, trims and validates it, creates the note,
  and returns the saved wall item.
- `PATCH /api/notes/:id` accepts `{ text }`, validates and replaces the text,
  and returns the updated note without changing its creation timestamp.
- `DELETE /api/notes/:id` deletes the note and returns the repository's normal
  successful deletion response.
- The existing `GET /api/media` catalogue includes notes in the same cursor
  sequence as ready media.
- All note mutations and catalogue reads use the existing Worker session
  middleware, same-origin checks for state changes, and protected
  `private, no-store` responses. Do not add a public note endpoint.
- Invalid text, unknown IDs, unauthenticated requests, and database failures
  return explicit errors; failed edits or deletes leave the displayed note
  intact.

## Implementation boundaries

- `migrations/`: create the notes table and its ordering index.
- `shared/media.ts`: define the note and combined wall-item types; update the
  catalogue type.
- `worker/`: validate and persist note operations, and merge notes into the
  existing paginated wall feed using a deterministic cursor order.
- `src/components/Wall.tsx` and `UploadPanel.tsx`: entry point, creation flow,
  refresh, and read/edit/delete dialog state.
- `src/gallery-layout.ts`, `MemoryGallery.tsx`, and `App.css`: flexible-width note
  layout and styling while retaining media aspect ratios, frame gaps, virtualization,
  lazy loading, drift, and reduced-motion behavior.
- `tests/`: focused Worker, validation, pagination, and gallery-layout coverage.
- `README.md`: document note behavior, privacy, and the 280-character limit.

## Acceptance criteria

- Both authenticated clients can create a note; logged-out clients cannot list,
  create, edit, or delete notes.
- Whitespace-only notes and text longer than 280 Unicode code points are
  rejected consistently by the API; accepted text is trimmed and persists.
- Notes and ready media share one cursor-paginated, stable newest-first feed.
  Page boundaries do not omit or duplicate items, including timestamp ties.
- Notes appear as fully readable paper-style cards among media, do not alter
  existing media crops or wall spacing, and participate correctly in
  virtualization and reduced-motion behavior.
- Full text can be read; edits persist without changing the note's original
  creation position, and failed saves preserve the previous text.
- Confirmed deletion removes the note; cancelled deletion or a failed request
  does not hide it.
- Existing media uploads, ordering within loaded batches, video playback, and
  authentication remain unchanged.
- Focused note and mixed-feed tests pass along with the relevant build and lint
  checks.

## Constraints

- Keep the React/Vite frontend and same-origin Cloudflare Worker API.
- Use D1 for note text and metadata; R2 remains private and is not used for notes.
- Do not expose Cloudflare credentials or add identity tracking.
- Do not deploy, alter production resources, or rotate secrets without explicit
  operator authorization.
