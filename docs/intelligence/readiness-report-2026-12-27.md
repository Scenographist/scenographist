# Intelligence readiness, 27 December 2026

**No level from L0 to L5 is met, and no real model has run.** Nearly all software exists. What is missing is real material, real runs and people in separate roles. Written by a session that also wrote part of the software, so it is not an independent assessment.

The current state of each requirement is in the [programme register](programme-register.md) and, for programs, in [acceptance-manifest.json](acceptance-manifest.json). Tests keep both in step with [qualification-levels.json](qualification-levels.json). Of 32 requirements, 0 are met, 22 need an owner decision and 28 wait for something outside this repository.

**The research counts below were not recalculated.** They come from the first private import. The seven archives and the original specification can't be opened from here. **On 29 December** a [second import](research-reconciliation.md#second-import-29-december-2026), run outside these sessions, gave the same counts.

## 1. Implemented and verified

"Verified" means that automated tests pass on made-up data, and that a reviewing agent which hadn't written the code attacked it. No person has reviewed it.

| Area | What it does | Record |
| --- | --- | --- |
| Approved material | Installs only a signed generation, notices a rolled-back store or checkpoint, rechecks rights that were granted before | [generation-sync](generation-sync.md), [checkpoint](checkpoint-authority.md), [recheck](admission-recheck.md) |
| Memory | Survives interrupted writes, corrupt and duplicate entries, stale backups, withdrawal and a change of reviewer key | [memory-store](memory-store.md), [memory](memory.md) |
| Bounded agents | Chooses a measured role, closed tools, exact calculation, evidence for each claim, refusal, leases, budgets, no unapproved network or files | [specialists](specialists.md), [agent-session](agent-session.md), [supervisor](supervisor.md), [team](team.md) |
| Local model | Admits one exact model and runtime, starts it, measures it | [model-admission](model-admission.md), [runtime-verification](runtime-verification.md) |
| Evaluation | Sealed tasks, task sets fixed in advance, hidden journey suite, pilot records | [sealed-eval](sealed-eval.md), [real-task-sets](real-task-sets.md), [blind journeys](../blind-journey-suite.md), [pilot](../pilot-study-procedure.md) |

## 2. Integrated on 27 December

Only the changes this report was written with. Other open pull requests are not listed here.

| Change | What it adds |
| --- | --- |
| [#1561](https://github.com/Scenographist/scenographist/pull/1561) | An agent may run only the model and runtime that were measured |
| [#1562](https://github.com/Scenographist/scenographist/pull/1562) | [Resource register](resource-register.md), [domain cases and sealing](sealed-cases.md), acceptance manifest |

## 3. Evidence from made-up data only

- Every backup and restore. **No real store has been restored.**
- Every agent run: scripts gave the answers.
- Every signed admission, memory entry and research finding.
- GPU memory readings, which came from a made-up `nvidia-smi`.
- Pilot records and hidden-suite runs.

## 4. Real evaluations that are missing

- Import of the seven original archives by someone other than the first importer.
- Restore from the private store, checked by another person.
- One approved model on one approved machine: the 36 general cases, then the 56 domain cases, then a sealed set.
- 50 real tasks for L2, and the larger sets for L3.
- Hidden journey suite (#576) and the 12-studio pilot (#579).
- A real CI failure with its verified repair (#605).

## 5. Resources that are not approved

| Count | Recorded result |
| --- | ---: |
| Resources staged | 162 |
| With independently verified rights | 0 |
| Admitted for any use | 0 |
| Evidence rows without a settled resource | 65 of 429 |
| Resources named without an original row | 20 |
| Archives an agent here can open | 0 of 7 |

No model, runtime, machine or corpus is approved either.

## 6. Decisions for the owner

1. **Give access to the specification and the seven archives**, or name someone who runs the [commands](resource-register.md) on them. **Done for the import on 29 December.** The specification is still missing, and so are the originals behind the 20 IDs.
2. **Answer the 22 open rows.** The [register](programme-register.md) has a proposal for each.
3. **Approve one model, one runtime and one machine**, separately.
4. **Name people:** an author of sealed cases and tasks, a runner, a grader and a reviewer, and who reviews resource rights. None of them may have worked on the agents.
5. **Set the number of sealed cases for each domain.**
6. **Set up the private store**, and name who checks a restore.
7. **#576:** name the reviewer who writes the hidden cases and the runner, fix the checks and the build, and say what a failure means.
8. **#579:** approve the criteria and allocation, name who runs sessions, grades and keeps the name list, set payment, contact and deletion dates, and have the consent text reviewed. Recruitment, recording and production access are three separate approvals.
9. **#605:** decide whether a repair may be proved from a browser report, and from a pull request's own runs. At the time only reports of Worker and client tests on `main` counted. **Decided on 28 December:** a pull request's own runs count too, under the conditions in [repair.md](repair.md). Browser reports still do not.
10. **#394:** apply or change the wording proposed there, and decide on a second comparator.

## 7. Remaining work and closure, by issue

| Issue | Left | Can it close? |
| --- | --- | --- |
| #598, #601 to #604, #606 to #609, #611, #612, #614 to #618, #621 to #623, #625, #626, #629 to #632 | Real runs belong to the levels, not to these issues | Closed |
| #613 | The import ran again on the real archives on 29 December, with the same counts | Yes, once the owner accepts that run |
| #624 | #613 | With #613 |
| #605 | One real failure with its repair | No |
| #627 | #605 | With #605 |
| #628 | #591 to #594, #619 and #620: independent review, a receiving application, a real GPU | No |
| #576 | A hidden set, a runner, and a run on a release build | No. The harness is ready |
| #579 | Decision 8, #576 and #147, then twelve studios | No. Procedure and records are ready |
| #394 | Rights-cleared data, a comparison plan and approval to train | No |
