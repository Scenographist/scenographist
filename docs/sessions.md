# Sessions: the rules any storage must keep

**Nothing in the product uses this yet.** `shared/sessions.ts` says what a session is and what can be done with it.
`worker/test/session-contract.ts` tests those rules against any storage: the real one below, and one in memory. No route
or screen reaches either yet.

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

- **A row in `project_chats`** (migration `0049_work_sessions.sql`) with the names, dates, state, scene and whether a
  proposal waits. It is only the list. An old chat has origin `chat` there; it is not a work session yet and stays where it is.
- **One Durable Object per session** (`WorkSession`), named by owner and session id, with everything else. It decides
  when the two differ. The row is put right the next time the session is opened.
- **One more object per account**, with only the ids of deleted sessions. A list asks it once, so an older database
  cannot list a deleted session again.

`worker/services/sessions.ts` is the only way in. Creating writes the row first, hidden, so private text always has a row
that leads to it. Deleting marks the id, clears the conversation, then drops the row. Repeating either finishes it.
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
project, or a person's newest sessions in all their projects.

## A waiting proposal

- A session has at most one. It keeps what is needed to check it against the scene again: the words, the objects meant,
  the calls, who read them (rules or a model) and the scene revision.
- A new one replaces it. The message of the old one stays and says "set aside".
- It ends as applied, rejected or set aside. A repeat changes nothing, and another decision is refused. Only "applied"
  may follow "set aside", because the scene did change.
- A message can say what happened: a question back, a proposal, applied, undone, or the scene changed. It holds ids only.

## Asking again

- Creating a session twice with the same id and input gives one session.
- A reply still running after two minutes counts as failed. A result that arrives later is not kept.
- A failed question runs again under the same operation id. An answered or cancelled one does not.
- Each run names its own `attempt`, in `begin` and in `finish`. Without it a late "failed" of the first run would end the second.
  If the session shows another attempt as running, another request already does the work.
- Repeating `finish` after a lost answer gives `true` when that message and its files are saved, and writes nothing.
- Work that ends while its project is in Recently deleted ends there too. `finish` answers `false`; a result is dropped, and
  the question counts as failed.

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
