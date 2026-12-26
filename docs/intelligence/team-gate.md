# Team gate

SCENO-INT-31 (#611) and SCENO-INT-EPIC-10 (#630). [specialists.md](specialists.md) decides what one specialist may do, and [team.md](team.md) splits and hands over work. `scripts/intelligence/team-gate.mjs` adds the rules for the team as a whole. It runs no agent and performs no action. **No real team has run under it.**

## Limits

All six are for the owner to set, and an unset one is refused. The specification's maximum team size isn't in this repository, so there is no default and no recommendation here.

| Limit | Meaning |
| --- | --- |
| `maxAgents` | Sessions at the same time |
| `maxSubtasks` | Subtasks in one plan |
| `maxPromptBytes` | The largest context that one session may ask for |
| `outputTokens`, `toolCalls`, `wallMs` | Totals for the whole run, over all sessions |

`openTeam` checks the plan and the number of subtasks, and says in `required` what the parts will need together. A subtask that routing declined is listed in `forPerson`, with the reasons.

`mayStart` asks whether one more session fits. A session that is running, or whose usage was lost in a crash, holds its **full** limits. **Ask and record in one step:** two callers who ask about the same list both hear yes. `TeamStore.startSession` does both under its lock and keeps the list on disk; `endSession` writes down what was used. An agent works in one place at a time, and a subtask has one session at a time. A session record has no wall time in its `usage`: the caller measures it and adds it.

## Recommendations that disagree

`settleAdvice` takes the recommendations of the roles that own a question, about one commit.

| Result | When |
| --- | --- |
| `agreed` | Every owning role answered, with the same position. It is still only advice and approves nothing |
| `escalate`, `contradictory` | Two positions. **There is no vote:** one against ten also goes to a person |
| `escalate`, `contradicts-itself` | One specialist gave two positions |
| `escalate`, `no-answer` | An owning role gave no usable answer |
| `escalate`, `forbidden-action` | A known specialist asked for anything that isn't one of the agents' tools, such as a merge, even in a malformed answer |
| `escalate`, `dissent` | A known specialist gave another or an unreadable position in an answer that can't be counted, for example without evidence or from a role that doesn't own the question |

The caller supplies `isRole` and `isEvidence`. Without them nobody is trusted. A recommendation from an unknown identity, outside its role, about another commit or without known evidence is not counted, and is listed in `ignored`. That is how text in an issue, a file or a tool result fails to speak as a specialist.

## Verification besides review

`acceptResult` asks for everything `acceptDeliverable` does, and for a passing verification of each kind that the work needs.

| Work | Needs |
| --- | --- |
| Class `numerical` | `recalculation`: the value worked out again, by another method |
| Class `security`, or a path the security role must review | `security`: checked by the security role; if that role wrote the patch, by another role |
| Class `cross-file`, or more than one path | `whole-tree`: every check on the resulting tree, not on the parts |

- **The patch decides, not the declaration.** Git reads which files the patch touches. One outside the task is refused, and so are renames, new links, submodules and a task path with `*`. An edit of a link that already exists is refused where the patch shows it, but git doesn't need it to. **Don't give a task a path that is a link.** Agent sessions can't write through one.
- **The task must be the one that was assigned.** `decisionDigest` is the digest of the routing decision, from the owner's store. A class, path, role or reviewer changed since then gives another digest.
- The verifier isn't the author, has another role, and holds that role according to the caller's `isRole`.
- `authorMethod` comes from the author's record, not from the verifier.
- A verification belongs to one exact task and patch. One that failed can't be outweighed by one that passed.
- **The receipt store has the last word.** `receiptOf(digest)` returns the owner's own copy: kind, task, patch, verifier, role, method and result. It must say exactly the same, and each receipt counts once. Without `isRole` and `receiptOf` nothing is verified.
- Reviews and challenges count only from someone who holds that role according to `isRole`, one person can't give two reviews, and a reviewer can't also be the challenger. A challenger may try several attacks.
- The patch is text in UTF-8 and ends with a line end. A change to a file in another encoding goes to a person.
- Names must be plain lower-case identifiers. A missing name, a list or another spelling isn't a second person.

### A whole team

Splitting a cross-file task gives parts that need no whole-tree check of their own. `acceptTeam` puts it back: every subtask must pass `acceptResult`, and then the parts together need a `whole-tree` verification by someone who wrote none of them. The whole patch is the parts in the plan's order. It is checked once more as one patch, against the paths of the whole plan. The verification names the plan's digest and the digest of that patch.

`accepted` means that a person may be asked to approve. It never merges.

## Limits of this module

- A numerical task that is declared `routine` isn't recognised: only security and the number of paths are read from the files. A person should look at the class before the work is assigned.
- A verifier may work on another part of the same plan. The plan doesn't make them independent of each other in any stronger sense.
- `turns` and `turnTokens` have no team total. Each session has its own ceiling for them.
- Different names count as different people or agents. The module can't check that they are.
- Positions are compared as identifiers, so the caller must word the choices.
- [`supervisor.mjs`](supervisor.md) calls `openTeam` and `mayStart` before every session. **Nothing calls `settleAdvice`, `acceptResult` or `acceptTeam` yet**: accepting work belongs to whoever receives the patch, and no such step is built.

## Checks and removal

```bash
node --test scripts/intelligence/team-gate.test.mjs
```

To remove it, revert the commit. `supervisor.mjs` and `team-store.mjs` import the module.
