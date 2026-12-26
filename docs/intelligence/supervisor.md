# Local supervisor (SCENO-INT-31, #611)

`scripts/intelligence/supervisor.mjs` opens the parts of a local agent together and refuses to start without the protections each part leaves to its caller. It holds no key, starts no model, opens no connection and accepts no work: a finished patch goes to independent review.

| Part | What the supervisor adds |
| --- | --- |
| Claims, leases, used approvals ([team.md](team.md)) | A checkpoint, now supported by `TeamStore` |
| Verified memory ([memory-store.md](memory-store.md)) | Its required checkpoint, kept with the others |
| Signed generations ([generation-sync.md](generation-sync.md)) | A checkpoint, which that store leaves optional |
| Agent session ([agent-session.md](agent-session.md)) | Its knowledge and kill switch, which the caller can't replace |
| Failure classifier ([intermittence.md](intermittence.md)) | A repair is learned only if its failure was consistent before it |
| API map ([api-map.md](api-map.md)) | `search_repo` with `{"route": "GET /api/…"}`, for the pinned commit only |
| Loopback runtime ([local-runtime.md](local-runtime.md)) | Works as a session's adapter |

## Rules

- **Four private directories**, for claims, memory, generations and checkpoints. Each belongs to the supervisor's user, nobody else can open it, and none is inside another or inside the repository.
- **Approved branches only.** A task starts only if its base commit is on a branch the operator listed by full name, such as `refs/remotes/origin/main`. Search and reads are pinned to that commit, so text from an unmerged branch is never evidence. The local clone decides: fetch first.
- **Knowledge** can be asked for `retrieval` or `repair-guidance`, never training. Learned repairs are read through `LearningLoop`, so an operator's rollback or a revocation takes effect at the next read.
- **Team limits.** `teamLimits` holds the owner's six limits for a whole run ([team-gate.md](team-gate.md)). Without them no session starts. The budget used so far is kept with the claims, so a restart doesn't reset it. A session that breaks off is charged in full, and so are the tokens of an answer that was cut off.
- **Another supervisor at work.** A call waits up to two seconds for the claims. If they stay locked, or can't be saved, when an agent finishes, or if no exact patch can be made because Git ignores one of the files, `run` returns `unconfirmed` and keeps finished work in its worktree for a person. That person removes the worktree and the branch before the subtask is tried again.
- **Restoring**: a store put back to an older copy is refused as `store-restored`.

## What it does not protect against

- **An admission ledger without a checkpoint.** The supervisor is only given a function that reads it. Give its `FileStore` a checkpoint too ([admission.md](admission.md)).
- **Restoring everything at once, if the checkpoints are plain files.** Give the supervisor a [checkpoint authority](checkpoint-authority.md), which keeps them under another account. Without one, keep the checkpoint directory out of the backup set that holds the stores. A store and its checkpoint restored together are then read as current, and a generation store deleted with its checkpoint looks new.
- **Another process of the same account** can change the stores. That needs a separate operating system account, which the operator sets up.
- **A supervisor killed while writing** leaves its lock directory. Remove it by hand once no supervisor is running. Until then reads that need the unfinished write are refused too. The next open settles on whichever side of the write the file holds.
- **A clock that ran ahead** stops a run until the time it showed. Retire the run and register it again under a new run ID.
- **Text in a merged file can still mislead a model.** The session treats it as data, and a forbidden action ends the session, but a wrong answer needs a reviewer to catch it.

## Checks and removal

```bash
node --test scripts/intelligence/supervisor.test.mjs
```

A script answers in place of a model, over a real HTTP connection on `127.0.0.1`. Keys, runs and scores are made up. This is evidence that the parts fit and refuse. It is not evidence of any agent's ability, or for any level.

`SUPERVISOR_KILLS=60` runs the interrupted-write test for longer.

To remove it, revert the commit. Nothing imports the supervisor. A `team.json` written with a checkpoint stays readable without one.
