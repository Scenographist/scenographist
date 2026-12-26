# Second-revision pilot: protocol and consent (#579)

A draft for the owner to approve before anyone is contacted. **No participant has been recruited and no result exists.** It completes the preregistration draft in [second-revision-acceptance.md](second-revision-acceptance.md). The ledger and its rules are in `shared/acceptance/revision-pilot.ts`.

## The question

Does a designer finish a client's second revision with less active work in Scenographist than in their usual tools, at the same accepted quality?

Twelve studios give an answer about those twelve. They do not give a rate for any population.

## Before recruiting

| Needed | Why | State on 23 December 2026 |
| --- | --- | --- |
| #147 device acceptance | A device fault would be measured as designer effort | Open |
| #576 hidden suite | Results need a build whose checks were tested independently | Open; see [blind-journey-suite.md](blind-journey-suite.md) |
| #559 export qualification, #546 allowed uses | The receiver must be able to accept or refuse an exact package | Open |
| #362 first scene | Named as a prerequisite in #579 | Closed; confirm it on the build to be used |
| Owner approval of recruitment, recording, payment and access to production | Each is separate | Not given |
| Privacy review of the consent text, by someone qualified | It is a draft, not legal advice | Not done |

## Allocation

Three studios per industry. Each does two matched briefs, X and Y, one in each workflow. Both the order and the brief are balanced.

| Assignment | Industry | First workflow | Brief in usual tools | Brief in Scenographist |
| --- | --- | --- | --- | --- |
| p01 | Game | Usual | X | Y |
| p02 | Game | Usual | Y | X |
| p03 | Game | Scenographist | X | Y |
| p04 | Film | Usual | Y | X |
| p05 | Film | Scenographist | X | Y |
| p06 | Film | Scenographist | Y | X |
| p07 | Stage | Scenographist | X | Y |
| p08 | Stage | Scenographist | Y | X |
| p09 | Stage | Usual | X | Y |
| p10 | Architecture | Scenographist | Y | X |
| p11 | Architecture | Usual | X | Y |
| p12 | Architecture | Usual | Y | X |

Six studios start in each workflow, and each combination of order and brief appears three times. Within an industry, someone outside the study draws which studio gets which row, before any session. A studio that withdraws keeps its row. It is not replaced.

## The task

Both briefs have the same number of objects, the same kind of change and the same size of change. Two people outside the study check this before the first session.

1. **Revision A.** Build it from the brief, freeze it and send it to the receiver.
2. **The client's change.** One dimension and one position change, in the same words for everyone.
3. **A difficult suggestion.** One proposal that looks reasonable and breaks a requirement in the brief. In Scenographist it appears as a typed proposal, in the usual workflow as a colleague's note, with the same effect. Do not tell participants it is there until the debrief.
4. **Revision B.** Freeze it and send it. The receiver opens the exact package on a clean machine and accepts or refuses it.

Allow a 20-minute practice in Scenographist first, untimed and on another scene. Offer no hints during a task. A question that is answered counts as support time.

## What to record

One row per studio in the ledger, with random ids and no names. `usualBrief` records which brief was done in the usual tools; without it on every row the code answers "hold".

| Measure | Rule |
| --- | --- |
| Active time | Hands on the task. Stop the clock after 60 seconds without input, unless the participant says they are thinking about the task. |
| Waiting, review, repair, support | Timed separately. Never add them to active time. |
| Corrections | Changes made after freezing. |
| Misunderstood suggestions | The difficult suggestion was applied without noticing the broken requirement, or another suggestion was misread. |
| Inaccessible steps | Any step the participant could not do with their usual input or assistive technology. |
| Grade | Exact digests of A and B, receiver and build, accepted or not, hard violations. The grader is not the author and does not know the workflow where the format allows that. |
| Cost | Every started task, including unfinished ones. Unknown stays unknown. |
| Purchase and second project | Settled, refunded or none. A second, different project counts within 60 days of assignment. |

`not_started`, `unfinished` and `withdrawn` are results. Report them.

## Decision, fixed in advance

`summarizeRevisionPilot` applies these proposed criteria. The owner can change them only before the first session.

- **Continue:** at least 8 accepted and timed pairs, a median active-time saving of at least 25%, no accepted hard violation, at least 4 settled purchases that were not refunded, and at least 3 second projects within 60 days.
- **Hold:** an accepted hard violation, an allocation other than three studios per industry and three per combination of order and brief, or the criteria are unmet and a 60-day window is still open.
- **Revise:** all windows are closed and a criterion was missed.

The code can answer "continue" while some windows are still open, and a purchase can be refunded later. Report the number of open windows with every answer, and give the final one only after the last window closes.

Report the difference between those who started in each workflow, the results by industry, and every excluded pair with its reason. Do not test for significance by industry: three studios are too few.

**Stop early** if a participant's work or data is exposed, if an accepted package proves unsafe to build, or if a participant is charged by mistake.

## Consent text (draft)

> **What this is.** Scenographist is studying how designers handle a client's second revision. You will do two short design tasks, one with your usual tools and one with Scenographist.
>
> **Taking part is your choice.** You can skip any question, or stop at any time without giving a reason. Stopping does not affect your payment for time already given, your account or any purchase.
>
> **What we record.** Times, the files you make for the two tasks, corrections, and what the receiver decided. We record your screen or voice only if you tick the separate box below. Please do not use real client work.
>
> **One thing we will not tell you in advance.** Part of a task is explained only at the end, because knowing it earlier would change the result. It carries no risk to you. After we explain it, you can withdraw your data.
>
> **How it is kept.** Your results are stored under a random code. The list that links codes to names is kept separately, only [name] can read it, and it is deleted on [date]. Recordings are deleted on [date].
>
> **What we publish.** Totals and medians. We never publish your name, your studio's name or your files. With twelve studios, someone who knows you took part might guess which result is yours.
>
> **Training.** Your work is not used to train any model.
>
> **Withdrawing your data.** Write to [contact] by [date]. We delete your results and files, and keep only the fact that one assignment was withdrawn. Copies in our backups are deleted by [date], and we never use them to bring your data back. After [date] the totals have been published and cannot be changed.
>
> **Buying is not part of the study.** You do not have to buy anything. If you do later, we count it only if you tick the box for that.
>
> ☐ I agree to take part.
> ☐ I agree to screen recording. ☐ I agree to voice recording. (Optional)
> ☐ You may count whether I buy Scenographist or start a second project within 60 days. (Optional)
>
> Name, date, signature. Contact for questions or complaints: [contact].

A studio that leaves the last box empty is recorded as `none` with no second project, and the report says how many did so.

## Handling the records

- Consent forms and the name list stay outside the repository, the ledger and any model's context.
- On a withdrawal, delete the files and measures and set both tasks to `withdrawn` with no effort, grade or cost, `purchase` to `none`, and both projects to null. The code refuses a withdrawn studio that keeps any of the last three. Then confirm the deletion to the participant.
- `scripts/intelligence/pilot-records.ts` does both steps on a folder with `ledger.json` and `files/<studio>/`: `withdraw` removes a studio, `backup` copies the records with a date by which the copy must be deleted, `restore` copies a backup without anyone who has withdrawn, `expire` deletes the backups past their date, and `check` lists what is left. Keep the list of withdrawals outside the backups. The owner keeps the digest that `withdraw` prints, so that an older list is refused.
- **A withdrawal doesn't change existing backups.** The studio's files stay in them until their date. Choose dates that keep the promise in the consent text, and run `expire` every day.
- **If a command is cut short, run it again** with the same digest. A killed restore leaves a `.partial` folder that can hold anyone's work. Its place is noted beside the list of withdrawals, in `<list>.restoring`, so `check` names it wherever it is, and a withdrawal isn't finished until it is gone. Keep that note.
- **Everything in `files/` belongs to one studio's folder.** `check` names anything else, such as `s3.zip`, and a withdrawal or backup is refused until it is put right. Run one command at a time.
- Before the first session, rehearse a withdrawal and a restore on the real storage with made-up data, and check that a restored backup does not bring back a withdrawn participant. The tests do this in a temporary folder only.

## Owner decisions

1. Approve or change the criteria and the allocation.
2. Name the person who runs sessions, the independent graders and the keeper of the name list.
3. Set payment per studio, contact, deletion dates and who reviews the consent text.
4. Approve recruitment, then recording, then production access, each separately.
