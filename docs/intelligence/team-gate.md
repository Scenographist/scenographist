# Team gate

SCENO-INT-31 (#611) and SCENO-INT-EPIC-10 (#630). [specialists.md](specialists.md) decides what one specialist may do, and [team.md](team.md) splits and hands over work. `scripts/intelligence/team-gate.mjs` adds the rules for the team as a whole. It runs no agent and performs no action. **No real team has run under it, and nothing calls it yet.**

## Limits

All six are for the owner to set, and an unset one is refused. The specification's maximum team size isn't in this repository, so there is no default and no recommendation here.

| Limit | Meaning |
| --- | --- |
| `maxAgents` | Sessions at the same time |
| `maxSubtasks` | Subtasks in one plan |
| `maxPromptBytes` | The largest context that one session may ask for |
| `outputTokens`, `toolCalls`, `wallMs` | Totals for the whole run, over all sessions |

`openTeam` checks the plan and the number of subtasks. A subtask that routing declined is listed in `forPerson`, with the reasons.

`mayStart` asks whether one more session fits. A session that is running, or whose usage was lost in a crash, holds its **full** limits, so sessions started together can't overspend. An agent works in one place at a time, and a subtask has one session at a time. A session record has no wall time in its `usage`: the caller measures it and adds it.

## Recommendations that disagree

`settleAdvice` takes the recommendations of the roles that own a question, about one commit.

| Result | When |
| --- | --- |
| `agreed` | Every owning role answered, with the same position. It is still only advice and approves nothing |
| `escalate`, `contradictory` | Two positions. **There is no vote:** one against ten also goes to a person |
| `escalate`, `contradicts-itself` | One specialist gave two positions |
| `escalate`, `no-answer` | An owning role gave no usable answer |
| `escalate`, `forbidden-action` | A known specialist asked for something no agent may do, such as a merge |

The caller supplies `isRole` and `isEvidence`. Without them nobody is trusted. A recommendation from an unknown identity, outside its role, about another commit or without known evidence is set aside and listed in `ignored`. That is how text in an issue, a file or a tool result fails to speak as a specialist.

## Verification besides review

`acceptResult` asks for everything `acceptDeliverable` does, and for a passing verification of each kind that the work needs.

| Work | Needs |
| --- | --- |
| Class `numerical` | `recalculation`: the value worked out again, by another method |
| Class `security`, or a path the security role must review | `security`: checked by the security role; if that role wrote the patch, by another role |
| Class `cross-file`, or more than one path | `whole-tree`: every check on the resulting tree, not on the parts |

- The verifier isn't the author and has another role.
- A verification belongs to one exact task and patch.
- One that failed can't be outweighed by one that passed.
- The caller's `isReceipt` says whether its receipt is real. Without it none is.
- Routing is worked out again from the same inputs, so a changed class or reviewer list is noticed.

`accepted` means that a person may be asked to approve. It never merges.

## Limits of this module

- A numerical task that is declared `routine` isn't recognised: only security and the number of paths are read from the files.
- Different names count as different people or agents. The module can't check that they are.
- Positions are compared as identifiers, so the caller must word the choices.
- `supervisor.mjs` ([#1011](https://github.com/Scenographist/scenographist/pull/1011)) should call `mayStart` before it starts a session. That link is not made here, because that code isn't on `main` yet.

## Checks and removal

```bash
node --test scripts/intelligence/team-gate.test.mjs
```

To remove it, revert the commit. Nothing imports the module.
