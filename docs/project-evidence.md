# Private evidence of a project

What a project's own files say, who checked it and who may use it (#545, #546, #551). It belongs to one project of
one account. It has nothing to do with the public Knowledge pages: no code reads both, and nothing here is public.

Types: `shared/project-evidence.ts`. Rules: `worker/services/project-evidence.ts`. Nothing reads a file by
itself: a person, or later a reading tool, submits each statement.

The page is Knowledge, at `/projects/:id/references` (`client/src/pages/references.tsx`). It lists sources, adds a file
or a newer version, and searches. `/references` opens the last project's Knowledge.

One source has its own page, at `/projects/:id/references/:sourceId` (`client/src/pages/reference.tsx`):

- **The original beside the statements.** It is the viewer of the saved brief (`document-view.tsx`, `pdf-page.tsx`).
  The PDF library loads only when a PDF opens. A statement of an earlier version opens that version's file.
- **A new statement** is marked by dragging or by typing four percentages and a page. It is saved as a suggestion.
  What the server would refuse is said first: a photo or a size without a written unit cannot be confirmed.
- **Sizes in the text** lists, when asked, the lines of the shown PDF page that may hold a size (`page-sizes.ts`). The
  browser reads the page's own text with the PDF library that is already open: no model, no request, no cost. Picking a
  size fills in the new statement: its place, words, number and unit, and leaves empty what the line does not say. A
  number that can be read in two ways, such as 1,250, stays empty too. Only the form saves it. The list can miss a size.
- **Confirm, Correct and Dismiss**, each with a reason. A correction is saved as confirmed.
- **Uses, versions side by side, and two deletions**: the source, or the file of the version in use.
- **What is typed** stays in this tab under the account that wrote it (`source-draft.ts`), with the operation ID of a
  change that was not acknowledged. The next try repeats it. A review and an approval carry no operation ID, so the
  page reads the source again after a lost answer.

Two statements that give one thing different sizes have a page too, at
`/projects/:id/references/conflict/:a/:b` (`client/src/pages/reference-conflict.tsx`). Knowledge lists every such pair,
and each statement on a reference's page links to the ones it disagrees with.

- **Both side by side**: the exact words, the size in the person's units, the source, version, place, day and state. The
  layout (`conflict-pair.tsx`) is the one the saved brief uses.
- **Keep** or **Use** settles the pair with `POST /resolve`. An empty reason is stored as "Kept 2.20 m instead of
  2.00 m". **Decide later** saves nothing. The scene does not change.
- **More than two** are settled one pair at a time. The page then lists the pairs that are left, as "Not settled yet".
- **A statement about more than one thing** loses its size for all of them when it is dismissed. The page names the others
  before the choice.
- **A confirmed size whose file is gone** is not compared, but it still blocks other sizes. The page says so and links to
  where it can be dismissed.
- **After a lost answer** it reads both statements again, and the same request can be repeated.

The pages leave out what the server has no field for: where a source came from, renaming it, members who may see it, a
free note on a statement, statements after the 200 changed last (search finds only those read in the version in use, and
no dismissed ones). They cannot set pins.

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
- **Sizes.** A size needs a known scale, and a photo has none. Two confirmed sizes for one output are refused, also when two requests confirm them at the
  same moment; a search
  shows a conflict between suggestions too, also when only one side matches the words.
- **Settling two sizes.** One request confirms `keep` and dismisses `drop`, or changes neither. It is refused when either
  one changed since it was read (409, with both revisions now), when the two do not disagree any more or a file is gone,
  and when a third size is confirmed already (409, naming it). A `keep` that was confirmed before stays as it was, with
  its own reason. The same request again gives the same answer.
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
| `POST /resolve` | Settles two sizes that disagree: `keep`, `drop`, `baseRevisions` of both, and `rationale` |
| `GET /:evidenceId/citation` | Gives a statement, where it comes from and whether it still holds |

`GET` and `PUT /api/chats/:chatId/evidence-sources` read and set the pins of a conversation.

**Without a use** a search is for the owner's own screen and includes suggestions. **With one** it returns only confirmed
statements of sources approved for exactly that use. Code that sends words to a model, a reviewer or an export must
name the use.

A citation's `state` is `current`, `superseded`, `corrected`, `not-confirmed`, `missing` or `withdrawn`. Show a
statement as fact only when it is `current`.

## For a session

`knowledgeReader(env, { use, chatId })` (`worker/services/knowledge-reader.ts`) gives a turn up to 20 confirmed statements for its
question, those with most of its words first. It has the shape that the session context takes as `evidence`
(#1377). **Nothing calls it yet:** which use a conversation has is not decided, and no model is connected.

- The use has no default. Without an approval for exactly that purpose, audience and venue, nothing comes back.
- A size has its number, the number and scale of the drawing, and its source, version and place. The text says that it is a person's reading and no measurement.
- A size that another statement contradicts says so, also when the other is only a suggestion. What the other one says is not given.
- It reads the rights as they are at that moment. Whoever keeps the texts for longer has to ask again before using them.

## Limits

200 sources and 1,000 statements a project, 20 pins a conversation, 20 results a search. Search compares words exactly;
it does not rank by meaning.

## Not decided or not covered

- Editors and members do not exist, so only the owner reads or decides (#545).
- Who else may approve, and how long decisions are kept (#546). They go with the project.
- Exports, reviews and packages do not ask for an approval yet. `approvedUses` in the project list shows what they
  would find.
- Reading statements from files automatically.
- Pins belong to today's chats. When sessions replace chats (`docs/sessions.md`), a session keeps its chat's ID.
