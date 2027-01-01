# Screens and the Worker: who asks for what

For the frontend redesign: what each screen can ask the Worker today, what is missing, and which issue covers it.
Checked against `main` at 057eb057 on 26 December 2026. The redesign's own branch was not available, so the
"Now" column describes the current client. Compare it with the redesign before relying on a row.

## Rules for every row

- **Access.** `session` means any signed-in person, and the answer holds only their own records. `owner` means the
  record must be theirs. For anyone else, and for a deleted record, the answer is 404, so an id reveals nothing.
  `worker/test/access-matrix.test.ts` holds the rule for every route and fails on a route without one.
- **Loading.** Show the last known data while reading again. Never show an empty state before a read has succeeded.
- **Errors.** Show the server's reason (`serverReason`). 400: keep what was typed. 401: sign in, then return.
  403: the plan does not include it. 404: it is gone. 409: someone changed it first; read again, never repeat the
  write by itself. 429 and 503: offer a retry. No answer at all: repeat with the same operation id.
- **Unavailable.** A control the server refuses is shown as unavailable with the reason from `GET /api/capabilities`.
- **Free actions.** Opening a project, writing a note and saving parameters start no generation and cost nothing.

"Session" in the last column is the Claude Code session that does the work. 39 is project data, sessions, commands
and context; 38 is billing and accounts; 42 is private project knowledge; "Frontend" is the redesign.

## Scenes and Projects

| Action | Now | Missing | Answer needed | Access | Loading and errors | Issue | Session |
| --- | --- | --- | --- | --- | --- | --- | --- |
| List scenes | `GET /api/dashboard/scenes` with `limit`, `cursor`, `q`, `discipline`, `stage` and `format` on the Studio home; without `limit`, everything at once, for New scene, sessions and the project page | Scenes of one project | `DashboardScenePage` | session | Keep the rows while the next page loads | #1089 | Frontend |
| List projects | `GET /api/projects` with `limit`, `cursor`, `q`, `category` and `status` on the Studio home; without `limit`, everything at once, for New scene, Files, Tasks and the full brief | Nothing | `Page<ProjectListItem>` | session | Same | #1089 | Frontend |
| Find a scene in the palette, and name the last one in the rail | `GET /api/dashboard/scene-titles` | Nothing | `{ id, title }[]` | session | Say so when offline | #1089 | None |
| See what needs you | `GET /api/dashboard/needs-you` | Nothing | `NeedsYou` | session | One failed part must not hide the rest | None | None |
| Resume where I was | Kept in this browser | A small store per account | Keyed values with a version | session | Fall back to the newest scene | #1107 | 39 |
| See if a project is active | `status` in `GET /api/projects` | Nothing: a draft with a scene or a message in it reads active | `draft`, `active` or `completed` | session | None | #1087 | 39 |
| Mark a project completed | `PATCH /api/projects/:id` accepts `status`; in a project's menu on the home and on its page | Nothing | `Project` | owner | Show the old status until saved | #1087 | None |
| Delete and restore | `DELETE /api/projects/:id`, `DELETE /api/scenes/:id`, `GET /api/deleted` | Nothing | 204; `DeletedItem[]` | owner | Restoring takes 30 days at most | #353 | None |

## Project page

| Action | Now | Missing | Answer needed | Access | Loading and errors | Issue | Session |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Open a project | `GET /api/projects/:id`, `GET /api/projects/:id/chats` | Nothing | `Project`, `ProjectChat[]` | owner | 404: back to Projects | #353 | None |
| Set parameters | Kept on the page only | Saving and use: in PR 1463. The panel must send them | `Project` | owner | Save the changed field only | #1085 | 39, then Frontend |
| Edit instructions | `PATCH /api/projects/:id` | Use in replies: in PR 1463 | `Project` | owner | Keep the text on failure | #1085 | 39 |
| Read a chat | `GET /api/chats/:chatId/messages`, everything at once | Pages | `Page<ChatMessage>`, newest page first | owner | Load older ones above without a jump | #1387 | 39 |
| Send a message | `POST /api/chats/:chatId/messages`, answers when the image is done | A confirmed price: PR 943. Then a recorded turn that can be replayed and cancelled | The turn and its state | owner | Show a failed turn, with a retry of the same id | #1388 | 39, after PR 943 |
| Keep unsent text on another device | Kept in this browser | A draft per chat, with a version | Draft and version; 409 when stale | owner | Offer both texts on 409 | #1389 | 39 |
| Ask for 3D, video or CAD | Refused by the server | A decision on which outputs exist | None yet | owner | Unavailable, with the reason | #1133, #1086 | Owner |
| Delete a chat | `DELETE /api/chats/:chatId` | Its images too: in PR 1461 | 204 | owner | Safe to repeat | #1373 | 39 |

## New Scene

| Action | Now | Missing | Answer needed | Access | Loading and errors | Issue | Session |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Create a free scene | `POST /api/scenes/create`, `GET /api/scene-creations/:id` | Nothing: one id creates one scene | The scene and its first take | session | After a lost answer, ask again by id | #353 | None |
| Break down a brief | `POST /api/breakdowns`, `GET /api/breakdowns/:id`, `POST /api/breakdowns/:id/retry`, `POST /api/breakdowns/:id/confirm` | Nothing | `Breakdown` | owner | Keep the brief when it fails | #6 | None |
| Know the price first | `GET /api/breakdowns/price` | Nothing | Credits | session | No price, no paid button | #6 | None |
| Continue on another device | `GET /api/projects/:id/brief-draft`, `PUT /api/projects/:id/brief-draft` | The brief on Scenes uses it; the New Scene sheet does not | `BriefDraft`; 409 when stale | owner | Offer both drafts on 409 | #134 | Frontend |
| Check brief and dimensions | In the sheet and again in the Worker | One shared rule for both | Reasons per field | session | Name the field | #836 | 39 |
| Choose a model | None | A list of approved models | Model, price and plan | session | Hidden until there is a choice | #1422 | 39, after a model list |
| Dictate | The browser's speech service | One shared control; the microphone policy blocks it now | Text the person can edit | None | Typing always works | #1222 | Owner, then Frontend |

## Studio

| Action | Now | Missing | Answer needed | Access | Loading and errors | Issue | Session |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Open and follow a scene | `GET /api/scenes/:id`, `GET /api/scenes/:id/live` | Nothing | `Scene` with its revision | owner | Say when the live link is lost | #5 | None |
| Edit | `POST /api/scenes/:id/ops` with `baseRevision` | Nothing | The new scene; 409 names the current revision | owner | Keep the edit and show the new state on 409 | #552 | None |
| Ask for a change in words | `POST /api/scenes/:id/commands/propose`, then `POST /api/scenes/:id/commands/apply` | A limit on what is sent for a large scene | Rows to approve, then the applied command | owner | 409: preview again before applying | #553, #1378 | 39 |
| Undo a command | `POST /api/commands/:id/undo` | Nothing for scene edits | The new scene | owner | Name what changed since | #552 | None |
| Save, compare and restore takes | `POST /api/scenes/:id/takes`, `GET /api/scenes/:id/takes` | Nothing | `Take[]` | owner | Warn about unsaved edits | #5 | None |
| Read the history | `GET /api/scenes/:id/ops` | Nothing | `SceneLog[]` | owner | None | #839 | None |

## Sessions, context and commands

Nothing here exists yet. What a session is (#1403) and where it is stored (#1405) wait for the owner, and so do
command names (#1413) and context sizes (#1411). Do not build a screen on a guess about them.

| Action | Now | Missing | Answer needed | Access | Loading and errors | Issue | Session |
| --- | --- | --- | --- | --- | --- | --- | --- |
| List, open, archive, clear, fork or delete a session | Chats in a project only | All of it | The session record | owner | Archiving never deletes a scene | #1368, #1385 | 39, after #1403 and #1405 |
| See how full the context is | None | The assembled context and its sizes | A list of what is in it, with counts | owner | Text as well as colour | #1377, #1380 | 39 |
| Pin a fact | None | Memory and pins | The pinned entries | owner | The person accepts a suggested fact | #1383 | 39, with 42 |
| Type a command | The rail's "/" lists screen actions only | A reader (PR 1462), a registry and a run route | A result, a question or a refusal | owner | Never send a mistyped command as a prompt | #1390 to #1395 | 39 |
| Attach project knowledge | None | Private knowledge | Approved sources only | owner | None | None | 42 |

## Tasks and Knowledge

| Action | Now | Missing | Answer needed | Access | Loading and errors | Issue | Session |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Plan tasks | `GET /api/tasks`, `POST /api/tasks`, `PATCH /api/tasks/:id` | Links to scenes and jobs, after a decision on what a task is | `Task` with links | owner | Making a task never runs anything | #1182, #1189 | Owner, then 39 |
| Run sprints | `GET /api/sprints` | Create, start and complete | `Sprint` | owner | One active sprint | #1088 | 39, if the tab stays |
| List and add references | `GET /api/projects/:id/evidence/sources`, `POST /api/projects/:id/evidence/sources` | "Came from" and renaming | `EvidenceSource` | owner | Adding again gives the same one | #546 | 42, then Frontend |
| Read a reference | `GET /api/projects/:id/evidence/sources/:sourceId`, `GET /api/projects/:id/files/:fileId` | Nothing | `EvidenceSourceDetail`, and the file | owner | Say deleted and withdrawn in words | #551 | None |
| Write, confirm, correct or dismiss a statement | `POST /api/projects/:id/evidence`, `POST /api/projects/:id/evidence/:evidenceId/review`, `POST /api/projects/:id/evidence/:evidenceId/correct` | Nothing | `EvidenceItem`; 409 when stale or in conflict | owner | Keep the words; repeat with the same operation id | #551 | None |
| Settle two sizes that disagree | `GET /api/projects/:id/evidence` names the pairs, `GET /api/projects/:id/evidence/:evidenceId/citation`, `POST /api/projects/:id/evidence/resolve` | Nothing | `EvidenceConflict[]`, `CitedEvidence`; both statements, or 409 and neither changed | owner | Keep the reason; the same request can be repeated | #551 | None |
| Replace a file, or record a use | `POST /api/projects/:id/evidence/sources/:sourceId/versions`, `POST /api/projects/:id/evidence/sources/:sourceId/approvals` | Exports and reviews that check a use | `EvidenceSourceDetail` | owner | Recording sends nothing | #546 | 42 |
| Remove a reference, or delete its file | `DELETE /api/projects/:id/evidence/sources/:sourceId`, `GET /api/projects/:id/files/:fileId/uses`, `DELETE /api/projects/:id/files/:fileId` | Nothing | 204 | owner | Say first what goes; safe to repeat | #546 | None |
| Read public help | `/help` and `/guides`, built into the app | `/knowledge`: articles, search and redirects | Static pages | public | Works signed out | #1424 to #1429 | 39 and Frontend |
| Simple mode | None | A shorter path over the same routes | The same scenes | owner | One switch back to the full tools | #1430 | Frontend |

## Settings: credits

| Action | Now | Missing | Answer needed | Access | Loading and errors | Issue | Session |
| --- | --- | --- | --- | --- | --- | --- | --- |
| See the balance (also in More) | `GET /api/billing/credits` | Nothing | `CreditAccount` | session | A failed read says so and shows no zero | #1078 | 38 |
| See what changed it | `GET /api/billing/credits/history` | Nothing | `CreditHistoryPage` | session | Say when older changes exist | #1078 | 38 |
| See when the plan renews or ends (also on Plans) | `GET /api/billing/plan` | Nothing | `PlanRenewal` | session | Every field null: show no date | #1191 | 38 |
| Buy credits (also on Plans) | `GET /api/billing/credits/top-ups`, `POST /api/billing/credits/top-up` | Approved packs and prices. Until then nothing is offered | `CreditOffers`; the address of the payment page | session | Not offered: no button, one line. Repeat the same operation id only after no answer | #1191 | 38 |
| See what became of a purchase | `GET /api/billing/credits/purchases/:sessionId` | Nothing | `TopUpPurchase` | owner | Say added only for `added`. Ask again a few times, then by hand | #1191 | 38 |

## Keeping this true

`scripts/ci/screen-contracts.test.mjs` fails when a route written here as `METHOD /api/…` does not exist.
A route still in a pull request is described in words until it merges.
