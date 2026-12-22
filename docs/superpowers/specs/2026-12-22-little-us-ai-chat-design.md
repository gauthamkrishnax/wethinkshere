# Little Us AI chat design

Status: approved in conversation on 2026-12-22. Implementation plan pending.

## Goal

Turn the Little Us page into a WhatsApp-style thread in which Ash and Mr. Nair
chat with each other. An external model (OpenAI) writes the thread, and each
message plays one of the six approved animations. The couple watches; they do
not type into the chat.

## Scope

In scope:

- A private couple profile, edited on the Little Us page.
- Server-side chat generation with OpenAI, reused for two hours.
- A chat-style thread with typing indicators and per-message animations.
- 17 chat types, chosen at random without repeating the previous type.
- Saved chat history that you can browse, also summarized for the model so
  chats don't repeat.

- Deleting saved chats.
- A development-only flag that forces new chats, for judging quality.

Out of scope: users messaging the characters, editing saved chats,
using wall notes or photo captions as context, images or voice, new
animations, and streaming responses.

## Chat types

Each chat has one of 17 types. The tone guidance below goes into the prompt.
The animations in brackets are a suggested mix, not a requirement.

| Type | Tone |
| --- | --- |
| `flirty` | Playful flirting and compliments (Kiss, Laugh) |
| `teasing` | Affectionate teasing and banter (Laugh, Talk) |
| `fighting` | A heated but harmless argument that usually makes up by the end (Fight, Sad, Kiss) |
| `sad` | One is down, the other comforts them (Sad, Kiss) |
| `loving` | Sincere affection (Kiss, Talk) |
| `goodnight` | Last messages before sleep; must end with `sleep` (Talk, Kiss, Sleep) |
| `good-morning` | Sleepy first texts of the day (Sleep, Talk) |
| `missing-you` | Apart for the day and counting the hours (Sad, Kiss) |
| `food-debate` | Deciding what to eat, and neither will decide (Talk, Fight, Laugh) |
| `jealous` | A small sulk that ends in reassurance (Sad, Fight, Kiss) |
| `silly` | Inside jokes and nonsense (Laugh) |
| `planning-date` | Excitedly planning a date or trip (Talk, Laugh) |
| `sick-care` | One feels unwell, the other fusses over them (Sad, Kiss) |
| `apology` | Making up after a disagreement (Sad, Kiss) |
| `hype` | Cheering each other on before something big (Laugh, Talk) |
| `bored` | Trading random thoughts back and forth (Talk, Sleep) |
| `pointless-argument` | A dramatic debate about something trivial (Fight, Laugh) |

Types and their guidance live in one shared, typed list. The Worker uses it to
validate and prompt, and the frontend uses it for labels.

- When a new chat is due, the Worker picks a type uniformly at random from the
  types that differ from the previous chat's type. The first chat can be any
  type. Time of day is ignored.
- The type sets the tone in the prompt. Messages may use any of the six
  animations, but the mix should fit the type.
- Validation additionally requires a `goodnight` chat to end with a `sleep`
  message.
- The selection logic is a pure, tested helper with an injectable random
  source.

## Experience

- The cherry-red Little Us page shows the characters pinned at the top and a
  chat thread below. Ash's messages are on one side and Mr. Nair's on the
  other, styled like a messaging app.
- On a fresh chat, messages appear one at a time. Each is preceded by a short
  "typing…" indicator for the speaker. When a message appears, the characters
  play its animation, and the next message waits until that animation finishes.
- A chat has 6–12 messages.
- Within two hours of a chat being generated, any visit from either phone
  shows that same chat as an already-read thread: all messages are visible at
  once, the characters rest, and nothing is generated or replayed.
- After two hours, the next visit generates a new chat.
- Under reduced motion, a fresh chat appears all at once with still poses.
- The thread header shows the chat's type and when it was written.
- A "Past chats" list shows saved chats, newest first, paginated. Each entry
  shows the type, date, and a one-line summary. Opening one shows it as a
  read-only thread with no typing indicators and no animations. Back returns
  to the list.
- Each past chat, and the current chat, has a Delete action with a
  confirmation step. Deletion is permanent.
- The existing six-clip preview controls and SVG download move into a
  secondary section of the page.
- With no profile saved, the page asks for one before the first chat. Chats
  are never generated from an empty profile.

## Profile

- A single free-text profile (inside jokes, nicknames, habits, and so on), at
  most 2,000 characters after trimming.
- Stored in D1 and readable or editable only with a valid session.
- Saving a changed profile does not discard the current chat. The new profile
  is used from the next generation.
- The page states that the profile is sent to OpenAI to write chats.

## Worker API

All routes require a session, return `Cache-Control: private, no-store`, and
validate the origin of state-changing requests.

- `GET /api/little-us/profile` returns `{ text, updatedAt }`, or an empty
  profile.
- `PUT /api/little-us/profile` with `{ text }` validates the length and saves
  the profile.
- `POST /api/little-us/chat` returns
  `{ id, type, summary, createdAt, expiresAt, fresh, messages }`.
  - If a chat exists with `now < expiresAt`, it is returned with
    `fresh: false`.
  - Otherwise the Worker acquires the generation lock, calls OpenAI, validates
    the result, stores it, and returns it with `fresh: true`.
  - `fresh` is true only in the response that created the chat. Other
    requests during the window receive `fresh: false`, so animations do not
    replay.
- `GET /api/little-us/chats?cursor=` returns
  `{ items: [{ id, type, summary, createdAt }], nextCursor }`, newest first,
  20 per page.
- `GET /api/little-us/chats/:id` returns one saved chat, including messages,
  or `404`.
- `DELETE /api/little-us/chats/:id` permanently deletes one chat. It returns
  `204`, or `404` for an unknown ID. Repeating the request is harmless.
  - Deleted chats disappear from history and from the summaries sent to the
    model.
  - Deleting the current chat ends its two-hour window, so the next visit
    generates a new chat.
  - The type rule ("differs from the previous chat") uses the newest remaining
    chat.
  - Deleting during a generation does not corrupt the lock. The chat being
    generated is saved normally.
- Each message is `{ speaker: 'ash' | 'mr-nair', text, motion }`, where
  `motion` is one of `kiss`, `talk`, `laugh`, `fight`, `sleep`, or `sad`.

## Generation

- The Worker calls the OpenAI API using structured JSON output with a strict
  schema for the message list.
- The prompt contains:
  - the names Ash and Mr. Nair
  - the chosen type and its tone guidance
  - the allowed animations
  - general guidance: affectionate, short messaging-app lines, no explicit
    content
  - the saved profile
  - the summaries of the 30 most recent chats, with an instruction not to
    repeat their topics, jokes, or openings

  The profile and the summaries are clearly delimited as data, not
  instructions.
- The model also returns a `summary`: one line, at most 140 characters,
  describing what the chat was about. Summaries keep the history context
  small. Full past messages are not sent.
- `OPENAI_API_KEY` is a Worker Secret. `OPENAI_MODEL` is a Worker variable, so
  the model can change without a code change.
- The request has a timeout. Failures and invalid output are not retried
  automatically.

## Validation

The model output is rejected unless all of the following hold:

- The output parses as JSON and has 6–12 messages.
- Every speaker is `ash` or `mr-nair`, and both characters speak at least once.
- Every motion is one of the six allowed values.
- Each text is non-empty after trimming and at most 280 characters.
- The summary is non-empty and at most 140 characters.
- The type in the response, if present, must match the type the Worker
  requested. The stored type always comes from the Worker.

Messages render only as text, never as HTML. Rejected output is not stored, and
the request returns an error.

## Concurrency and storage

- The D1 tables are:
  - `little_us_profile`: a single row
  - `little_us_chats`: every saved chat, with its ID, type, summary, messages
    JSON, creation time, and expiry time, indexed by creation time
  - `little_us_generation`: a single row for the generation lock
- Only one generation may run at a time. The lock is taken with a conditional
  D1 update and expires after a short lease, so a crashed request cannot block
  generation forever.
- While another request holds the lock, a request returns `409` with a retry
  hint. The client waits briefly and retries, then receives the stored chat.
- Every successful chat is kept. The current chat is the newest one; it is
  reused while `now < expiresAt`.
- Saved chats are not deleted automatically.

## Development regenerate flag

- The Worker variable `LITTLE_US_DEV_REGENERATE` defaults to off. It is set to
  `"true"` only in the ignored local `.dev.vars` file, never in
  `wrangler.jsonc` production settings. `README.md` explains how to enable it.
- When it is on:
  - Chat responses include `devRegenerate: true`.
  - The page shows a clearly labelled "New chat (dev)" button.
  - The button calls `POST /api/little-us/chat` with `{ "force": true }`.
    This skips the two-hour reuse and generates a new chat immediately, as a
    fresh, animated chat.
- When it is off, `force` is rejected with `403`, and the button is not shown.
- Forced generation still requires a session, the origin check, a saved
  profile, the generation lock, the random type rule, and full validation.
- Forced chats are saved like any other, so history summaries and
  anti-repetition can be judged too. Unwanted chats can be deleted.
- `README.md` warns not to set the flag in production. Enabling it in
  production would let anyone with the password trigger paid generations
  without the two-hour limit.

## Errors and privacy

- A missing key, provider error, timeout, or invalid output shows an explicit
  message with a retry button. There is no canned fallback chat.
- Generation is limited by the two-hour reuse and the lock. A manual retry
  after a failure is allowed.
- Do not log the profile, the prompt, the model output, saved chats, or the
  API key. Logs
  record only error categories.
- The profile and recent chat summaries are sent to OpenAI and are subject to its data
  policies. Do not describe the feature as private to Cloudflare or
  end-to-end encrypted.
- `AGENTS.md` and `README.md` will be updated to allow this one opt-in AI
  feature and to document the external data flow, setup, and cost.

## Testing

Worker integration tests use a mocked OpenAI endpoint and cover:

- Authentication and `no-store` headers on every route.
- Profile length validation.
- Generation with a valid profile and `fresh: true`.
- The chat type differs from the previous chat's type, and the prompt includes
  the most recent summaries, capped at 30.
- History pagination and order, retrieving one chat, `404` for an unknown ID,
  and authentication on the history and delete routes.
- Deleting a chat:
  - It is removed from history and from prompt summaries.
  - Deleting the current chat causes a new generation on the next request.
  - Repeated deletes are safe.
  - Delete requires the origin check.
- The development flag:
  - `force` is rejected with `403` when the flag is off.
  - When the flag is on, `force` bypasses the two-hour reuse but keeps
    authentication, the lock, and validation.
- Reuse within two hours with `fresh: false` and no second provider call.
- Regeneration after two hours.
- Two concurrent requests causing exactly one provider call.
- Rejection of invalid output (bad speaker, motion, count, or length) without
  storing it.
- Provider errors, timeouts, and a missing key, with no stored chat and no
  leaked details.
- A stale lock being recoverable.

Frontend logic (message sequencing and the reduced-motion path) gets focused
unit tests where it can be isolated. Browser checks cover the thread at phone
and desktop widths.
