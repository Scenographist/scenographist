# Sessions: the rules any storage must keep

**Nothing in the product uses this yet.** `shared/sessions.ts` says what a session is and what can be done with it.
`worker/test/session-contract.ts` tests those rules against any storage. For now that is an in-memory one for tests.

## Waiting for the owner

| Decision | What it changes here |
| --- | --- |
| What one session is (#1403) | This describes one private session per project chat, as chats work today. One per project, or one shared by a team, needs other access rules |
| Where sessions live (#1405) | The interface only assumes a list in the database and private storage per session. It works without a new product |
| How long things are kept (#1408) | Nothing expires here |
| Which model answers (#1410) and context sizes (#1411) | `model` stays empty, and no size is set |

## What a session holds

Its id, project and title; the scene, only if a person chose one; creation and last activity; active or archived;
messages; what is running; what is selected; the model and its version; and what was used. The owner is not a field:
it comes from the signed-in request, and the storage checks it on every call.

A chat from before sessions becomes a session with the same id, so old links open. It gets no scene and no model,
and its earlier use is not guessed.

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
