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
- Edits not saved yet are not part of what is restored. Delete waits for an edit that is
  being saved, and says so before deleting a scene with edits that cannot be saved.
- Its files stay stored until it is deleted for good.
- Deleting a conversation, a file or a take is not covered: those go at once.
- A conversation's generated images go with it (#1373), and a project's when it is
  deleted for good. An image that a scene, a take, a render request or another
  conversation still uses is kept. Files attached to a message are not removed yet.

## How it works

Migration `0041_recently_deleted.sql` adds `deleted_at` to `projects` and
`scenes`, and `deleted_with_project` to `scenes`. A null `deleted_at` is a live row.

- `worker/db/deleted.ts` has the conditions every list and lookup adds.
  `worker/routes/deleted.ts` is mounted first and answers records addressed by
  their own id (jobs, exports, chats, breakdowns, commands, review links).
- One thing stays readable, by its owner alone: a stored file whose full storage address
  they already have (`/api/assets/…`). Nothing lists that address any more. Finding out
  whether only deleted items use a file meant searching every take for each file read.
- `worker/test/access-matrix.test.ts` proves it for every registered route. A new
  route that reads a scene or project fails there until it hides deleted ones.
- The hourly trigger deletes what is past its period, at most 25 items a time, by
  running the same handler that deletion used before, with its file clean-up. It is
  safe to run twice. Due items are picked at random, so failing ones cannot block the rest.
- That handler also writes the [deletion record](withdrawal-record.md) (#548), so an item
  is recorded only when it is gone for good. If the record cannot be reached, the item
  stays hidden and the next hourly run tries again.
- A scene's highest revision (#548) follows the same rule: its coordinator keeps
  everything while the scene is in Recently deleted, and only that number once it is
  gone for good.

## Deploying

The migration is additive. **Apply it before or with the Worker.** Until it is
applied everything reads as usual, but deleting a project or scene is refused with
"Deleting is not available yet. Nothing was changed."

### Going back to an earlier Worker

An earlier Worker does not know these columns: items in Recently deleted show as live
again, and people may go on working in them. Before this Worker is deployed again, clear
the marks, because by then everybody has seen those items as live:

```sql
UPDATE projects SET deleted_at = NULL;
UPDATE scenes SET deleted_at = NULL, deleted_with_project = 0;
```

If that step is missed, the first hourly sweep brings back what was saved meanwhile
before it deletes anything. An item that was only looked at stays deleted, and is deleted
for good if its 30 days have passed.
