# Verified memory on disk (SCENO-INT-32 #612, SCENO-INT-37 #617)

`scripts/intelligence/memory-store.mjs` keeps a `VerifiedMemory` ([memory.md](memory.md)) in one local directory, so that a restart forgets nothing. It runs no model, makes no network call and holds no key.

## Use

`new MemoryFile(directory, { checkpoint, ...trusted })`

- `trusted` is what `VerifiedMemory` takes: the admission authority, the qualification and evaluation catalogues, repository, baseline, tasks, curriculum and limits.
- `checkpoint` is a file outside the directory. Keep it out of whatever backs up or restores the directory.
- Call `create()` once. The other methods are `VerifiedMemory`'s, with the same arguments and results. The learning loop can use this in its place.

Every operation takes a lock, loads the state, decides, saves and only then returns.

## What a restart keeps

Entries with their repair records, generations, revoked claims, the learner's levels, and every evaluation receipt already used.

**Rights are never taken from the file.** At the first call after a restart, each admission is checked again. One that was withdrawn meanwhile, or whose reviewer key was revoked, takes its claim with it, and the memory falls back to the newest generation without it.

Tasks may be added between restarts. A changed or removed task is refused, because it could make a task a repair was learned from count as fresh. A changed curriculum starts the learner's levels again and keeps the knowledge.

## Older copies

The checkpoint names the one state the file may hold. An older copy is refused even if it is undamaged: it would undo an operator's rollback and let a used receipt count twice. A crash during a save is recovered at the next call.

## Backup and restore

- `backup()` returns the current state as bytes. Take one after each change.
- `restore(bytes)` is for the owner, when the file is lost or damaged. It accepts only the state the checkpoint names.
- With no such backup, or with the checkpoint lost, start a new memory in a new directory with a new checkpoint. Admit and evaluate the repairs again.

The backup holds repair records. Keep it as private as the directory.

## Refusals

| Code | Meaning and what to do |
| --- | --- |
| `store-restored` | The file isn't the state the checkpoint names. Restore the latest backup. |
| `older-backup` | This backup isn't the latest state. Use the latest one, or start again. |
| `no-state`, `invalid-state` | The file is missing, damaged, too large or a link. Restore the latest backup. |
| `no-checkpoint`, `invalid-checkpoint` | The checkpoint is missing or damaged. Start again. |
| `checkpoint-inside-store` | Move the checkpoint outside the directory. |
| `store-busy` | Another process held the lock for more than two seconds, or one crashed. Confirm it has stopped, then remove the empty `memory.lock` directory. |
| `state-exists` | `create()` was called on a memory that already exists. |
| `state-unreadable` | The new state couldn't be read back, so nothing was written. The memory still works. |
| `state-full` | The state would pass 48 MiB. |

A saved state from another repository or baseline, or one that no longer passes the current checks, throws a `TypeError`.

## Limits

- Someone who can write both the directory and the checkpoint can replace both. Keep them under the owner's account, out of the agents' reach.
- For one machine's local disk, not a network drive.
- The tests use synthetic repairs and scores. They are not evidence for any intelligence level.
- Nobody has yet practised a restore on real data.

## Checks and removal

```bash
node --test scripts/intelligence/memory-store.test.mjs scripts/intelligence/verified-memory.test.mjs
```

To remove it, revert the commit. Nothing else imports the module. Older code may refuse a file that newer code has written (`invalid-state`), so keep a copy from before the change.
