# Sessions: the rules any storage must keep

**The Studio and the session pages use it** ([below](#screens)). `shared/sessions.ts` says what a session is and what can be done with it.
`worker/test/session-contract.ts` tests those rules against any storage: the real one below, and one in memory. The
[routes](#routes) reach the real one.

**Decided by the owner on 26 December 2026:** one private session per conversation, with several allowed on one scene
(#1403), stored on Cloudflare without a new product (#1405).

## Waiting for the owner

| Decision | What it changes here |
| --- | --- |
| How long things are kept (#1408) | Nothing expires here |
| Which model answers (#1410) and context sizes (#1411) | `model` stays empty, and no size is set |

## What a session holds

Its id, project and title; the scene, only if a person chose one; creation and last activity; active or archived;
messages; what is running; the proposal that waits; what is selected; the model and its version; and what was used. The owner is not a field:
it comes from the signed-in request, and the storage checks it on every call.

A chat from before sessions becomes a session with the same id, so old links open. It gets no scene and no model,
and its earlier use is not guessed.

## Where it is kept

In code this is a **work session**: `sessions` and `X-Session-Id` already mean the sign-in.

- **A row in `project_chats`** (migration `0100_work_sessions.sql`) with the names, dates, state, scene and whether a
  proposal waits. It is only the list. An old chat has origin `chat` there; it is not a work session yet and stays where it is.
- **One Durable Object per session** (`WorkSession`), named by owner and session id, with everything else. It decides
  when the two differ. The row is put right the next time the session is opened.
- **One more object per account**, with only the ids of deleted sessions. A list asks it once, so an older database
  cannot list a deleted session again.

`worker/services/sessions.ts` is the only way in. Creating writes the row first, hidden, so private text always has a row
that leads to it. Deleting marks the id and the row, clears the conversation, removes its files, and drops the row last. The
session is gone for the person from the first of these. Repeating either finishes it, and the hourly clean-up finishes a
deletion that nobody repeats.
**The final deletion of a project clears its sessions first**, because the database would drop their rows by itself.
While a scene is in Recently deleted, its sessions can still be read and forked, but no new one starts on it. When it is
deleted for good they stay and name no scene. The old chat routes answer "not found" for a work session.

**Limits**
- A database restored to before a session was made has no row for it. Its text is then kept, and nothing shows or deletes it.
- Cloudflare can restore a Durable Object to a moment in the last 30 days, so deleted text can be recovered there by an
  operator for that long. The database has the same limit.
- After the release that adds `WorkSession`, no earlier version of the app can be deployed again
  ([migration-register.md](migration-register.md)).

## Lists

A list shows a session's names, dates, state and whether a proposal waits. It opens no private storage. It covers one
project, or a person's newest sessions in all their projects. It can be cut down to one scene, or to names that hold some
letters. Upper and lower case are the same, also for letters with an accent.

## Names

A session can be renamed while it is active. A creation that is asked for again after that still gives the same session,
under its new name.

## A waiting proposal

- A session has at most one. It keeps what is needed to check it against the scene again: the words, the objects meant,
  the calls, who read them (rules or a model) and the scene revision.
- A new one replaces it. The message of the old one stays and says "set aside".
- It ends as applied, rejected or set aside. A repeat changes nothing, and another decision is refused. Only "applied"
  may follow "set aside" or "rejected", because the scene did change.
- A message can say what happened: a question back, a proposal, applied, undone, the scene changed, or an answer that was
  read from the scene. It holds ids only; an answer also has the scene's revision and, for seats, the row and number.

## Asking again

- Creating a session twice with the same id and input gives one session.
- A reply still running after two minutes counts as failed. A result that arrives later is not kept.
- A failed question runs again under the same operation id. An answered or cancelled one does not.
- Each run names its own `attempt`, in `begin` and in `finish`. Without it a late "failed" of the first run would end the second.
  If the session shows another attempt as running, another request already does the work.
- Repeating `finish` after a lost answer gives `true` when that message and its files are saved, and writes nothing.
- Work that ends while its project is in Recently deleted ends there too. `finish` answers `false`; a result is dropped, and
  the question counts as failed.

## Routes

`worker/routes/sessions.ts`, with the inputs in `shared/session-api.ts`. Every answer is `private, no-store`. Someone
else's session is always 404. A refusal by the rules above is 409 with `details.problem`.

| Route | Does |
| --- | --- |
| `GET /api/sessions?state&projectId&sceneId&q&chats&limit&cursor` | Lists, with the names of project and scene, whether the scene is in Recently deleted, and `counts` of all pages in each state. `q` looks in session names only, never in what was said. `chats=1` adds the project chats from before sessions (`origin` "chat") |
| `POST /api/sessions` | Creates. The same `operationId` gives the same session |
| `GET /api/sessions/:id` | The session and the proposal that waits |
| `PATCH /api/sessions/:id` | Either `title`, or `state` (`archived`, or `active` to bring it back) |
| `GET /api/sessions/:id/messages?limit&cursor` | The newest page first, each in reading order: `items`, `next`, `total` |
| `GET`, `PUT /api/sessions/:id/draft` | Unsent text. A stale version is 409 |
| `POST /api/sessions/:id/ask` | Saves the question, reads it by the fixed rules, saves the answer |
| `POST /api/sessions/:id/proposal/recheck` | Checks the waiting proposal on the scene as it is now ([how](takes-and-command-rail.md)) |
| `POST /api/sessions/:id/proposal/apply` | Applies it, for the `revision` the person saw it for |
| `POST /api/sessions/:id/proposal/reject` | Turns it down. With `outcome: "set-aside"` it ends as set aside: the person changed the object by hand instead |

- **Session routes are available on every plan.** They organise existing work and do not start a paid job. The quote, entitlement and spending controls remain in force for any paid work elsewhere.
- **Ask runs no model and costs nothing.** What the rules cannot read is answered with what can be asked. [Some
  questions](#questions-the-scene-answers) are answered from the scene. When several
  objects fit, the answer names them in its `refs`, and the pick comes back in `mentions` of a new question.
- The same question sent again gives the saved answer. It is 202 with no answer while another request still works on it.
- **Apply takes free changes only, and refuses a scene that moved on.** The person then sees a new check, and applies
  for its revision. If the words mean something new there, that new change is applied.
- A proposal changes the scene once. An apply that stopped half way is completed by the next question, apply, check or refusal.
  When a refusal arrives while the change is being applied, the scene changes, and the conversation then says "applied".
- **The take and the command are named after the change**, such as "Opening, width 2 m to 2.2 m", because a take can be
  shared. A material was typed by the person, so the name only says "new material". The take's summary still names it,
  as the scene itself does.
- `POST /api/commands/:id/undo` adds "Undone" to the session the change came from, unless that is archived or deleted.
- While its scene is in Recently deleted, or when it has none, a session can be read, and Ask, Check and Apply say why not.
- A project chat is only listed here. It is read and written by the project's routes, and any other session route answers 404.

| Route | Does |
| --- | --- |
| `POST /api/sessions/:id/clear` | Starts a fresh context, for the `generation` on the page. Sent again it clears nothing more; from a page further behind it is 409 |
| `POST /api/sessions/:id/fork` | Copies the messages up to `through`. The same `operationId` gives the same copy. A list names the session a copy is from in `parent`, without a title once that one is deleted |
| `DELETE /api/sessions/:id` | Deletes for good, also while something runs. It answers how many messages and files were removed, and what stays and why; sent again, the same |
| `GET /api/sessions/:id/turns/:operationId` | One question and what became of it |
| `POST /api/sessions/:id/turns/:operationId/cancel` | Stops a question that is queued or running. One that ended is answered as it is |

| `GET`, `POST /api/sessions/:id/pins`, `DELETE /api/sessions/:id/pins/:pinId` | The person's pins: a message copied as it was, or a fact in their own words. 409 `full` when one does not fit; none is shortened |
| `GET /api/sessions/:id/ledger` | What still holds in the ledger. There is no route that adds to it |

What a turn may give a model, and its two routes: [session-context.md](session-context.md). No screen uses these yet.

## The ledger

`shared/session-ledger.ts`: what must never be lost or reworded. Prices, approvals and their use, reserved and settled credits,
refusals, locks, rights and the plan. The server only adds to it. Each entry stays the exact text it was saved as.

- **A sentence that says "approved" approves nothing**, whoever wrote it: only an approval entry for a live price does.
- An approval is for one price, digest and scene revision. One operation can use it, once; the same operation may ask again
  after a lost answer. An expired or used one never holds again.
- A copy of the session gets the refusals, locks, rights and plan, and nothing about prices.
- The credit tables stay the authority on credits. Whoever spends still checks the price and the balance as they are then.
- Nothing in a session costs credits yet, so nothing writes prices here yet.

## Pins and memory

- **A pin** belongs to one session. Clear and archive leave it. A copy gets the pins up to its last message. At most 20, and
  8,000 bytes together. Limits per plan wait for the owner (#1411).
- **Project memory** (`shared/project-memory.ts`) is rules and an interface, tested on a fixture. It belongs to one
  project only and is never used in another (owner, 28 December 2026). It has no storage and no route yet. What a model or an imported file
  proposes is used only after a person accepts it. Entries that contradict each other are both shown.

## Turns

A question is saved as **queued** before anything reads it. `start` lets it run, once and for one attempt, so a question that
was cancelled first is never read and two requests never do the same work. It ends as **completed**, **failed** or
**cancelled**. `turns` in a page of messages has the state of each question on it.

- A failed turn says `too-long` (no end within two minutes, also when the request was killed), `stopped` (an error) or
  `project-deleted`. It runs again under its own id, and `runs` counts them. A cancelled one needs a new question.
- Nothing is charged for a question today, so a cancel has no credits to give back. A job is cancelled where jobs are.

### Questions the scene answers

`worker/services/sceneAnswers.ts`. A request is first read as a change, as always. A question changes, starts and costs nothing.

| Asked | Answered from |
| --- | --- |
| "How many objects are there?", "How big is the bench?", "How big is the scene?" | The scene, in its own units. Objects that share a name are all given, with their place |
| "What changed since Take 2?", "… since the last take?" | That take's snapshot beside the scene. A take is found by its name or its number; when two fit, it asks which |
| "What changed since I was last here?" | The scene's list of edits. A visit is known only from the person's sessions on this scene, and ends after half an hour without a message. Without an earlier one it says so |
| "What does the last row see?", "Which seat sees least?" | `sightlines()`, as in the Sightlines panel with "People block the view" on |
| "What can you do here?" | The same list as "I can't read that yet" |
| "Make a video" | The reason from [the request router](request-router.md), or where the app does make it. Never a promise |

- An answer read from the scene names its revision. When the scene has moved on, the bar and the conversation say so.
- **The last row** is the one farthest from the acting area. **An answer about seats is an estimate, and always says so.**
- **The seat calculation has a limit** (`SEAT_WORK`, under a second on the server). It counts seats, objects and distance. Above it the answer points to the
  panel, which works in the browser and exists for stage scenes only.
- **Show the worst seat** looks from that seat in the Studio's own viewport, also over Plan and Front. "Back to your view", Escape,
  a saved change or the next question ends it, and the view is as it was. In the full workspace the button is in the conversation only.
- A text with both a change and a question is not acted on: it asks which comes first.
- Not here: questions about references (#1489).

## Screens

- **All sessions** (`/sessions`): open and archived ones with their counts, Archive and Bring back, and project chats,
  which open on their project's page (`/projects/:id?chat=:chatId`). If that chat is gone, the page says so and opens no other. The search covers the names of projects, scenes and
  sessions, and says so.
- **New session** (`/sessions/new?scene=:id`): one scene and a name. A session without one is called "Session on" and its scene.
  When the scene has a take, the page also links to its newest one in Takes, where Branch is.
- **A project's page** lists its five newest open sessions under its chats.
- **The rail** has the three newest, New session and All sessions. On a phone, More has the same rows.
- A session opens its scene at `/studio/:sceneId?session=:id`, where it goes on ([below](#in-the-studio)).
- A session whose scene is in Recently deleted opens that page; one without a scene opens its project. On that project's page
  it is not a link.

### In the Studio

`client/src/lib/session-desk.ts` holds the conversation on screen; the simple Studio and the full workspace share it.

- **Opening a scene makes no session.** The first question does, named after it, and the address then names the session.
  The same creation is sent until it is confirmed, so a lost answer makes one.
- A `?session=` that is unknown, someone else's, deleted, archived or about another scene opens the scene as usual and says
  so. One that could not be read just now is not called gone: it can be tried again.
- **The text** is saved two seconds after a change, and at once when the field is left or the window hidden. After a refusal
  or without an answer it stays on the page and is tried again ten seconds later, or when the connection is back. The
  browser asks before a page with unsaved words is closed. That includes text typed before there is a session.
- When the text was changed elsewhere and here, **both are shown and the person chooses**. Nothing is saved until then. When
  one of the two is empty, the other is kept.
- **What waits** is read when the session opens and when the person comes back to the window: the proposal, checked on the
  scene as it is now, or the question to answer. A question without an answer can be asked again under its own id. A change that was decided in
  another window goes, with a sentence.
- An answer without a proposal does not replace one that waits: closing the answer shows it again.
- An answer that comes after the person went to another session or page is kept in the conversation it belongs to.
- A proposal of a session is applied as a whole. Reject is said only once the server has it.
- **Conversation** shows the messages, thirty at a time, with Undo on each applied change. It has Precision's place beside
  the scene, one of them at a time, and is in the Ask sheet on a phone. In the full workspace, Commands opens it
  in the simple Studio, and closing it goes back; the workspace that the browser keeps stays as it was chosen.
- What is on the page is in memory, per account. The browser stores none of it.

#### When the scene changed

`client/src/components/sessions/stale-proposal.tsx` shows both halves, in the bar, the Ask sheet and the full workspace.

- **What changed**: the scene's own list of edits since the proposal, newest first. An edit is "from" a session only when the
  scene's log names the command and the command names one of the person's sessions. Otherwise only the time and the edit are given.
  A revision that only noted a take is left out.
- **What the proposal means now**: the check runs by itself when the scene moves on, and when the session is opened. The result is still the
  same change, a new proposal, or a reason with Ask again and Reject. Apply names the revision that was checked, and is off
  while a check runs or the page does not show that revision yet.
- **Decide later** folds it away on this page. The proposal stays in the session: after a reload it is checked and shown again.
- **A change by hand to the same object** on this page (its place, size, turn, shape or material, or removing it) sets the
  proposal aside once it is saved, and says so. The words stay in the conversation, and in the field if it was empty. An edit made
  anywhere else, one from before the proposal, or an Undo, sets nothing aside: the two halves are shown.
- **An Apply that loses the race** applies nothing, says so, and the proposal is checked again.
- The old place of each changed object is outlined in white. After a reload it comes from the scene's list of edits; an
  object that was added before that list begins has no outline. An older revision cannot be opened.

## Four different things

| Action | Messages | Context for a model | Files | Can be undone |
| --- | --- | --- | --- | --- |
| Archive | Kept, read-only | Kept | Kept | Yes, by opening it again |
| Clear | Kept and readable | Starts empty | Kept | No |
| Fork | Copied up to a chosen message | Copied | Stay with the first session | Delete the copy |
| Delete | Removed | Removed | Removed | No |

None of them touches the scene or the project.

## Isolation

- Someone else's session, a deleted one and one that never existed give the same answer: not found.
- A session closes as soon as its project is gone, and a project's new owner does not get its sessions.
- Two sessions about one scene share nothing but the scene. Edits go through the scene's own revision check.
- An object is always named with its scene, because two scenes can use the same object id.
- A result is matched by its operation id. If the session was deleted or the work cancelled, `finish` answers `false`
  and the caller removes the files it made.
- A deleted session leaves a mark in its private storage. An older database backup therefore cannot bring it back.
- Asking twice with one operation id starts the work once. The same id with other text is refused.

## Not decided or not covered

Separate encryption keys (#1407), how long a job may live (#1404), deleting one message, and sharing a session.
