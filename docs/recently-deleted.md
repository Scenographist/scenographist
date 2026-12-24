# Recently deleted (#353, #514)

Deleting a project or a scene hides it at once and keeps it for 30 days
(`DELETED_DAYS` in `shared/schema.ts`). Its owner can restore it from
**Recently deleted**, linked from Scenes and Projects and found in Commands.
After that it is deleted for good.

## What a person sees

- **Delete…** and **Rename…** are in the actions menu of a scene or project, in the
  project's options, and in Studio's Commands for the open scene. A confirmation
  says what goes and for how long it can be restored.
- A scene that goes with its project comes back with it. One deleted before keeps
  its own row, and can be restored once its project is.
- Work still queued or running is stopped, and does not start again on restore.
- Review links, connected apps and API tokens tied to the scene read nothing until
  it is restored, then work again unless they have expired meanwhile.
- The space it uses still counts until it is deleted for good.
- Deleting a conversation, a file or a take is not covered: those go at once.

## How it works

Migration `0040_recently_deleted.sql` adds `deleted_at` to `projects` and
`scenes`, and `deleted_with_project` to `scenes`. A null `deleted_at` is a live row.

- `worker/db/deleted.ts` has the conditions every list and lookup adds.
  `worker/routes/deleted.ts` is mounted first and answers records addressed by
  their own id (jobs, exports, chats, breakdowns, commands, review links, assets).
- `worker/test/access-matrix.test.ts` proves it for every registered route. A new
  route that reads a scene or project fails there until it hides deleted ones.
- The hourly trigger deletes what is past its period, at most 25 items a time, by
  running the same handler that deletion used before, with its file clean-up. It is
  safe to run twice.
- The deletion records of #548 (#911, #939) are written by that handler, so an item
  is recorded there only when it is gone for good, never while it can be restored.

## Deploying

The migration is additive. **Apply it before or with the Worker.** Until it is
applied everything reads as usual, but deleting a project or scene is refused with
"Deleting is not available yet. Nothing was changed."

To go back to an earlier Worker, note that it does not know these columns: items in
Recently deleted would show as live again. Nothing would be lost.
