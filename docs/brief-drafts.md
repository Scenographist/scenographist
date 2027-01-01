# Brief drafts (#134)

A project's brief draft is saved on the server, so a designer who closes the
browser reopens it with every field and reference intact. This is the backend
contract and a typed client. Dashboard's From brief offers explicit Save draft
and Resume saved draft for a chosen existing project. Audience, units, dwell,
access and deliverables are optional and folded into the saved-draft options.
The complete private #149 First project design still needs review.

## Storage

One JSON object per project in R2 at
`users/{userId}/projects/{projectId}/brief-draft.json`. There is no migration.
The draft sits beside the project's Files prefix (`…/files/`) but outside it, so
Files never lists it. Deleting the project deletes it.

Discarding a draft does not remove the object: it replaces it with a
content-free marker (`discarded: true`, the next version, no brief, fields or
references). Reads treat the marker as no draft (404), and deleting the project
removes it too.

**Compatibility.** No migration. This Worker reads drafts stored before the
marker existed: they have no `base`, so a lost acknowledgement replays by the
older rule (`version` is `baseVersion + 1`), and a discard or re-create
continues their version count. Rolling the Worker back past this change is not
safe once a draft has been discarded: the older Worker would read the marker as
a draft with an empty brief at the marker's version. Roll forward instead.

## Routes

All three routes check project ownership first. Another user's project answers
404, as in Files.

| Request | Result |
| --- | --- |
| `GET /api/projects/:id/brief-draft` | `BriefDraft`, or 404 when there is none. `Cache-Control: private, no-store` |
| `PUT /api/projects/:id/brief-draft` | `{ draft, replayed }`: 201 when created, 200 when updated or replayed; 409 `{ details: { draft } }` when stale |
| `DELETE /api/projects/:id/brief-draft?version=N` | 204, also when already gone; 409 when the draft is at another version |

The PUT body (`putBriefDraftSchema` in `shared/brief-draft.ts`):

```ts
{ baseVersion: number,        // 0 to create; otherwise the version you loaded
  mutationId: string,         // fresh per save, the same across its retries
  brief: string,              // may be empty while typing
  discipline: Discipline | null,
  references: ({ kind: "asset", key } | { kind: "file", fileId })[],  // ≤ 6
  fixedDimensions?: { width, depth, height },
  fields?: { audience?, units?: "m" | "ft", dwell?, access?, deliverables? } }
```

## Compare-and-set

- **Stale tab.** A save whose `baseVersion` is not the stored version is
  refused with 409. The response carries the current draft, or `null` if
  another tab discarded it. Nothing is overwritten.
- **Simultaneous saves.** Two saves from the same version both pass the version
  check. The write itself is a conditional R2 put on the read's etag (or "no
  object yet"), so exactly one lands and the other gets 409.
- **Discard racing a save.** A discard is a conditional write of the marker on
  the etag it read, like a save. If a save from the same version lands between
  the discard's read and its write, the discard is refused with 409 and the
  current draft. An acknowledged save is never removed by a discard that
  started earlier. (R2 has no conditional delete, which is why there is a
  marker.)
- **Discard, then a fresh draft.** Versions keep counting through a discard: a
  draft created after discarding version 1 is version 3, not 1. A tab still
  holding the discarded draft's version 1 therefore gets 409 for a save or a
  discard. Clients use the `version` the server returns and never assume a
  fresh draft is version 1.
- **Lost acknowledgement.** If a save landed but its response was lost, the
  client retries with the same `mutationId` and `baseVersion`. The stored
  draft then carries that `mutationId` and was written from that
  `baseVersion`, so the server answers 200 with `replayed: true` and writes
  nothing. A save that was refused (400, for example a reference that fails the
  breakdown's checks) stored nothing, so the corrected save with the same
  `mutationId` is a first write. An uncertain discard
  can simply be retried: a missing draft answers 204.
- `client/src/lib/brief-draft-client.ts` returns `saved`, `conflict`,
  `uncertain` (network loss or 5xx: retry with the returned `mutationId`) or
  `refused` (4xx).

## References

The server resolves every reference to an R2 key itself:

- `asset`: a key returned by `POST /api/assets`. It must match
  `users/{userId}/{YYYY-MM-DD}/asset-….{png|jpg|webp}`. Any other key is
  refused: another user's key, a path with `..`, a URL, or another object of
  the owner such as a draft.
- `file`: a project file id (#152, #191). The key is built from the draft's
  own project, so an id from another project, even the same owner's, does not
  resolve. The client never sends a file key or URL.

The resolved keys then pass the breakdown's own reference checks
(`validateBreakdownReferences`): PNG, JPEG or WebP; non-empty; at most 5 MiB
each and 15 MiB in all; unique; matching signature. A saved draft never holds a
reference the breakdown would refuse. Files may hold PDFs and GIFs, but those
are not breakdown references.

On read, each reference reports `status: "ready"` with its `key`, or
`"missing"` with `key: null` if the upload or file was deleted after saving.
Missing references are shown, not silently dropped.
A save may resend a reference the draft already holds even after it went
missing, so other edits (and #146's `attachToDraft`) still save; it stays
`missing`. Only references the stored draft already holds get this
exception: a new reference must exist and pass every check.

**Interrupted uploads.** A reference enters the draft only after its upload
succeeded (#200 keeps receipts in the form; #191 covers the upload's uncertain
outcome). An upload interrupted before then is not in the draft. After a
restart the designer sees the saved references and re-selects only the missing
one.

## Settling conflicting sources (#551)

When two sources give different values for the same dimension of the same
output, the saved brief offers **Keep current** and **Propose change** with an
optional reason. Either one is a single `resolve` write to
`POST …/brief-draft/assertions`: `{ kind: "resolve", keep, drop, rationale }`.
It confirms `keep` and dismisses `drop`. Both keep their earlier source, status
and reason in `previous` (last four). Other assertions do not change, and
neither does the scene.

It is refused when the two no longer conflict, when the kept source has changed,
is a photo or has no scale, or when it conflicts with another confirmed source.
A retry with the same `mutationId` returns the first result.

Rollback: stored drafts keep the same format, so an older Worker reads them. It
only refuses new `resolve` requests.

Both sources of a conflict are shown where they were read
(`client/src/components/dashboard/source-region.tsx`). Every other saved source
has **Show source**.

| Source | What is shown |
| --- | --- |
| Image crop | The picture with the area outlined. **Open picture** shows it large inside the app, and **Enlarge** moves to the outlined area |
| PDF region | A blank page with the area outlined. **View page N here** draws that page inside the app with the area outlined, one page at a time. **Open page N** opens the file in the browser's own reader |
| Brief excerpt | The words underlined in the saved brief, with up to 60 characters around them |
| GLB frame | The part number and frame, in words |

A PDF is drawn in the browser by pdf.js (`client/src/components/references/pdf-page.tsx`),
which loads when the first PDF opens. Everything it needs comes from the app's
own address. A page is a flat picture of at most 5 million pixels: its scripts,
form fields and links do nothing, and notes drawn on it are shown. The area is
measured on the page as it is seen, after the turn and crop the file asks for.
A locked file, a file too damaged to open, or a page that pdf.js reports as
broken is not shown, and the view says so. A picture it cannot read counts as
broken on every page that uses it. Damage inside compressed data, both page
content and pictures, is not always reported. Such a page can be shown with
parts missing and no warning, so a page that is shown is not proof that the file
is whole.

The area is also given in words, as distances from the left and top edges. When
the brief changed after an excerpt was read, its place is not shown.

## Optional fields and the breakdown

Empty or whitespace-only fields are stored as absent. `breakdownRequestFromDraft`
builds the `POST /api/breakdowns` body. With every optional field empty and no
fixed dimensions, it is the same JSON the New scene sheet sends today, so a
brief with all optional fields empty behaves exactly as now. The optional
fields are not sent to the breakdown model yet. Where they land in the scene
(#185's plan metadata, units in scene settings) follows the signed First
project design.

## Still open for #134

- The First project UI: reopen prompt, conflict and missing-reference states,
  fields. This also covers the keyboard-only flow, which extends
  `tests/e2e/keyboard-brief-to-review.spec.ts`. It waits on design sign-off.
- A draft needs a project id. The New scene sheet creates its project lazily
  (#207), so the UI must decide when the first save creates the project.
- #146 (Drive import, S01): imported documents should land as project files and
  join a draft as `{ kind: "file", fileId }`. There is no third reference kind.

## UI state checklist (for the First project UI, after sign-off)

This maps the public design state IDs (`149.FP.{D|P}.{state}`, see
`docs/design-flow-acceptance.md`) to the contract. The UI waits on owner
sign-off of those frames, and the checklist doesn't stand in for them.

| Design state | Contract condition | What the UI must do | Evidence today |
| --- | --- | --- | --- |
| `empty` | `GET` → 404, or a draft with `brief: ""` | Today's New scene sheet, unchanged; a first save uses `baseVersion: 0` | e2e: the empty-field body equals the sheet's own request |
| `partial` | Draft saved, some fields or references absent | Reopen offers the draft; absent optional fields stay empty, not "unknown" | worker + e2e restart |
| `saved` | `saveBriefDraft` → `saved` | Show saved state; keep `draft.version` as the next `baseVersion` | e2e restart (version 2, both references ready) |
| `interrupted` | An upload failed or was uncertain; the draft holds only committed references | Keep the saved reference; offer to retry only the missing one (#200's in-form receipts) | e2e: second upload cut off, then retried after restart |
| conflict (no frame ID) | `saveBriefDraft` → `conflict` with `current` | Keep the user's unsaved text and show the other tab's draft; never auto-overwrite | e2e stale tab |
| uncertain save | `saveBriefDraft` → `uncertain` with `mutationId` | Retry with the **same** `mutationId` and `baseVersion` | e2e lost acknowledgement |
| missing reference | reference `status: "missing"` | Show the reference as missing with a re-upload action; don't drop it silently | worker test |
| discarded (no frame ID) | `discardBriefDraft` → `true`; `GET` → 404 | Treat as `empty`; a fresh save uses `baseVersion: 0` and keeps the returned `version` (it continues past the discarded one) | worker lifecycle + e2e lifecycle |
| stale after discard (no frame ID) | `saveBriefDraft` → `conflict` with `current` (the fresh draft, or `null`) | As conflict: keep the user's text, show the current draft, never auto-overwrite | worker lifecycle + e2e lifecycle |

**Sign-off status (main `1d0bc38`, #149 open):** no First project state is
signed. S08's private boards exist, but owner sign-off is pending, so every row
above is backend contract and evidence only. The UI for all of them is
design-blocked, the two rows without a frame ID included.

Still unverified for #134: the keyboard-only flow through these states. It
extends `tests/e2e/keyboard-brief-to-review.spec.ts` once the UI exists.
Physical keyboards and spoken AT belong to #147.

## Tests

- `worker/test/brief-drafts.test.ts`, with synthetic PNG bytes and a local fake
  model: lost acknowledgement, stale tab, simultaneous saves, two references
  reopened after a restart and submitted to the breakdown, missing references,
  all-empty fields, ownership and resolution, and cleanup on project delete.
- `worker/test/brief-draft-lifecycle.test.ts`: a discard racing a save from
  the same version, a stale tab after a discard and a fresh draft, a refused
  save followed by a valid retry, a draft stored by the previous Worker (no
  `base`) carried through replay, discard and re-create with the marker holding
  no content, and a discard and stale tab kept away from a second project.
- `client/src/lib/brief-draft-client.test.ts`.
- `tests/e2e/brief-draft-recovery.spec.ts`: the merged typed client, bundled
  unchanged into real Chromium pages, against the disposable local Worker, D1
  and R2. Seven cases, among them:
  - a restart in the middle of a two-image draft with every optional field;
  - empty fields compared byte for byte with the body today's New scene sheet
    sends (the request is intercepted, so no model call);
  - a stale tab;
  - a lost acknowledgement after the Worker commits, for a save and for a
    discard.
  - after a lost acknowledgement, a discard and a fresh draft, a stale tab can
    neither erase the acknowledged edit nor reach the second project's draft.
  A "restart" is a new browser context restored from the persisted session
  cookie only. It is not an OS-level browser kill.

## Regional evidence (#551)

`POST /api/projects/:id/brief-draft/assertions` edits evidence within an
existing draft using the same R2 compare-and-set as draft saves. Send
`baseVersion`, a UUID `mutationId`, and one `change`. Requests and draft
responses are owner scoped. A lost acknowledgement can replay the same request.
The normal draft GET exposes its assertions and conflicting dimension pairs.
Existing draft saves preserve assertion data.

- **Bind** adds an unverified suggestion. PDF page and crop, image crop, brief
  text range and GLB frame are supported. A file locator binds to the existing
  content digest under the current project's Files prefix. A text range uses
  UTF-16 offsets and pins the exact excerpt. Range text is inert.
- **Review** requires a designer rationale. Palette and contextual assertions
  can use photos. A photo or missing scale cannot establish a dimension.
  Competing dimensions name the output and their canonical metre values. A
  conflicting value cannot replace a confirmed one without an explicit review.
- **Replace file** reopens each non-dismissed assertion bound to the replaced
  digest, keeping up to four previous source locators, reviews and rationales.
  Existing dimension scale is cleared. **Rebind** supplies a corrected region
  and scale only for an assertion awaiting review. The replacement does not
  alter other sources, scene geometry or frozen takes.

Locators and scale are manually authored. The endpoint checks file ownership,
content type and the text range, while PDF page existence and GLB node existence
are not extracted or certified here. Nothing automatically applies to geometry,
runs inference or spends credits. Private artboards and source overlays remain
separate. Older readers ignore the extra draft response fields. An older writer
may drop the optional evidence data, so use a forward fix after storing it.

Local synthetic evidence:
`npm run test:worker -- worker/test/brief-reference-evidence.test.ts worker/test/brief-drafts.test.ts worker/test/brief-draft-lifecycle.test.ts`
passed 26 tests. The fixture covers replacement and rebind, conflicts,
cross-project and cross-owner refusal, all four source locators, and a
legacy-shaped save preserving optional experiential fields and evidence.

The 390 px dashboard browser test interrupts a second photo upload, saves the
first photo and experiential fields, restarts the browser and explicitly resumes.
It then retries the missing photo and confirms two ready references on the server.
The saved-draft disclosure shows source roles, confirmations, scale gaps and any
conflicting values. Visual region selection and review controls remain separate.

### Reopening and resolving a draft in the dashboard

The dashboard compares the whole draft before applying a loaded version. It
checks the brief, discipline, ordered references, fixed dimensions and optional
fields. If someone edits the current brief while a read is in flight, those
edits stay in the form. A different saved version offers **Use saved version**
or **Save my edits over saved draft**. The second action uses the displayed
version for compare-and-set. If another edit wins before it saves, the dashboard
keeps the local content and offers the newer version.

This device keeps the whole form of an unsent brief, with the saved draft it
belongs to (`client/src/lib/kept-brief.ts`), once it holds text, a reference or a
detail. Leaving Scenes or reloading then loses none of it, and the next save is
an edit of that version. Until a project is
picked, a draft is resumed or **Save draft** is pressed, a brief follows the most
recent project; from then on it stays with its own. It belongs to one draft at a
time: saved in another project, it no longer continues the first one. An uploaded
picture goes with the text to another project; a project's own file does not.

### One draft on this device, for Scenes and New scene

Scenes and the New scene form write the same draft, under the same key, through
one hook (`client/src/hooks/use-kept-brief.ts`). A change is kept as it is typed.
While New scene is open over Scenes, Scenes follows it.

New scene **goes on with the draft** when it is opened with no words (New scene,
Voice, Draw, a start) or with the draft's own words (Review brief). It writes back
unchanged what it does not show: the experience details, the saved draft it
belongs to, a missing picture and another project's own file. The project it was
opened for is shown and not written; one picked in the form is. The room size may
be known in part (`size`, optional, so an older draft still opens). Scenes uses
it once it has all three sizes. A size on screen goes along when another project is
picked. Clear and Undo clear never change the project shown.

A **new project** named in either form is the draft's destination in both, before the
project of a saved draft, until another is chosen. Once it is made, with a parts list
or a scene, the draft holds its id and drops the name, so it is made once.

It **leaves the draft alone** when it shows other words: a project's message, a recipe, a
refused request or an old parts list. It then says "Another draft is kept on this
device". A refused request shown beside the draft's own words stays with the draft:
its kind, size and project are shown, and written only once they are changed. Closing asks before edited words would be lost; where no draft is kept, they
become the draft. A parts list made from the draft's own words comes back when its
project is opened or picked; one made from other words is offered.

| What happens | What the form does |
| --- | --- |
| Clear draft | Drops words, pictures, size and details. **Undo clear** brings them back until something new is written |
| Another tab changes the draft | "Draft not kept · changed in another tab". The words stay on screen. An edit here takes the place back; a clear does not touch the other text |
| Another tab begins a draft while this form is empty | Scenes shows it. New scene says that another draft is kept, and does not write over it |
| Another tab clears the draft | The words stay here, not kept, until the next edit |
| Storage is blocked or full | It says so, and closing New scene asks. Scenes takes only what New scene changed and keeps its own details |
| A scene is made from the words | They go from the draft. A picture that no scene received stays |

The scene's name and words heard but not added are not part of the draft.

Both pickers take PNG, JPEG and WebP (`client/src/lib/picture-rule.ts`), as the
breakdown does.

### Saving it with a project

**Save draft** sends the form as it is at the press. The version decides: the
server refuses it when there is a draft this form is not on, and the dashboard
asks, unless that draft already says the same. Resuming does not ask when
nothing would be lost: the form is empty, or each part is as in the draft or as
it was when this form took it. **Save my edits over saved draft** sends the
form as it shows. Details and fixed dimensions that only the draft has are kept,
shown in the form and named in the status; one emptied here is removed. The disclosure shows fixed dimensions and can remove them. A reply
that arrives after the text was cleared or went into a scene changes nothing in
the next text. A save does not replace another tab's newer text on this device.

The disclosure shows one next question, led by an unacknowledged save or a
version choice. An unavailable reference stays listed with its state and can be
replaced using the attachment controls. An interrupted upload without a receipt
still needs to be selected again. Saving and resuming use the draft API. Starting
breakdown is a separate action.
