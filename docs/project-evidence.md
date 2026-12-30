# Private evidence of a project

What a project's own files say, who checked it and who may use it (#545, #546, #551). It belongs to one project of
one account. It has nothing to do with the public Knowledge pages: no code reads both, and nothing here is public.

Types: `shared/project-evidence.ts`. Rules: `worker/services/project-evidence.ts`. Nothing reads a file by
itself: a person, or later a reading tool, submits each statement.

The page is Knowledge, at `/projects/:id/references` (`client/src/pages/references.tsx`). It lists sources, adds a file
or a newer version, and searches. It cannot yet write, confirm or correct a statement, record an approval, remove a
source or set pins. `/references` opens the last project's Knowledge.

## The parts

| Part | What it is |
| --- | --- |
| Source | A project file, and the files that later replaced it. Each replacement is a new version |
| Statement | Something read in one version, with the brief's assertion model: the place in the file, a size, a palette or context, and the outputs it affects |
| Approval | The owner's decision for one version and one use: purpose, audience and venue together |
| Pin | A source that one conversation may use, at the version somebody chose |

## Rules

- **Project.** Every query names the account and the project. An ID from another project answers "not found", exactly
  like one that never existed. The same bytes in two projects share no approval, statement, picture or count.
- **Suggestions.** Every statement starts as a suggestion. Its words are data and are never followed as instructions.
- **Sizes.** A size needs a known scale, and a photo has none. Two confirmed sizes for one output are refused; a search
  shows a conflict between suggestions too, also when only one side matches the words.
- **A newer file.** Statements of that source go back to review. Others stay. A note can be confirmed again after a
  look at the new file. A size cannot: it needs a correction with its new place.
- **Corrections.** The old statement stays readable and names the one that replaced it.
- **Approvals.** All decisions are kept, and the newest for the same version and use counts. Approving A never approves
  B, a new version, another audience or another venue. Withdrawal and expiry work on the next request.
- **Deleted or withdrawn files** support nothing, whatever the tables say. Deleting a file names its source first.
- **Retries.** A statement and a correction carry an operation ID. The same one again gives the first answer; other
  words under it are refused.

## Routes

All need a signed-in owner and answer `Cache-Control: private, no-store`.

| Route under `/api/projects/:id/evidence` | Does |
| --- | --- |
| `GET /sources?cursor&limit` | Lists sources, up to 50 a page |
| `POST /sources` | Adds a project file as a source; again gives the same one |
| `GET`, `DELETE /sources/:sourceId` | Shows versions, approvals and statements; removes the source, not its file |
| `POST /sources/:sourceId/versions` | Puts a newer file in its place, from `baseVersion` |
| `POST /sources/:sourceId/approvals` | Records a decision about one use |
| `GET ?q&chatId&purpose&audience&venue` | Finds up to 20 statements, with a citation each, conflicts and outdated pins |
| `POST` | Adds a statement |
| `POST /:evidenceId/review`, `/correct` | Confirms, dismisses or corrects |
| `GET /:evidenceId/citation` | Says where a statement comes from and whether it still holds |

`GET` and `PUT /api/chats/:chatId/evidence-sources` read and set the pins of a conversation.

**Without a use** a search is for the owner's own screen and includes suggestions. **With one** it returns only confirmed
statements of sources approved for exactly that use. Code that sends words to a model, a reviewer or an export must
name the use.

A citation's `state` is `current`, `superseded`, `corrected`, `not-confirmed`, `missing` or `withdrawn`. Show a
statement as fact only when it is `current`.

## Limits

200 sources and 1,000 statements a project, 20 pins a conversation, 20 results a search. Search compares words exactly;
it does not rank by meaning.

## Not decided or not covered

- Editors and members do not exist, so only the owner reads or decides (#545).
- Who else may approve, and how long decisions are kept (#546). They go with the project.
- Exports, reviews and packages do not ask for an approval yet. `approvedUses` in the project list shows what they
  would find.
- Reading statements from files automatically, and showing the marked place on a page.
- Pins belong to today's chats. When sessions replace chats (`docs/sessions.md`), a session keeps its chat's ID.
