# Google Drive selected-file import (#146): boundary

Status: **not available**. `DRIVE_IMPORT_ENABLED` is `false`, there is no route, and Connect lists Google Drive as "Not available yet". This document fixes the boundary that the eventual route and #134's brief draft will plug into. `worker/services/drive-import.ts` implements it, and `worker/test/drive-import.test.ts` checks it against the synthetic fixture `docs/contracts/drive-selection.v1.fixture.json` (`drive-selected-vs-unselected`).

## Access model

- **Sign-in is unchanged:** `openid email profile` only. `worker/test/google-signin-scope.test.ts` (#186) pins this.
- **Drive is a separate grant** for `https://www.googleapis.com/auth/drive.file` only. Google then gives the app access to just the files the user picks in the Google Picker. Revoking the grant never signs the user out.
- **Only picked files are fetched.** The `DriveClient` interface has `getFile`, `download` and `exportFile`, all by file id. There is no list, search or folder call.
- **Order of refusals:** an id outside the selection is refused (`not_selected`, 404) before any Drive call. So is an expired selection (`selection_expired`, 410), and so is a selection used by another user or for another project (`not_owner`, 404).
- **Proof so far is synthetic:** that Google itself refuses an unselected file under `drive.file` can only be shown against a real Google project. That is prerequisite 1 below.

## Flow

1. The browser opens the Picker with the `drive.file` token. The Picker response (`{ action: "picked", docs: [{ id, name, mimeType, parentId }] }`) becomes a `Selection` through `selectionFromPicker`: at most 10 file ids, the owner, the project, and an expiry 10 minutes after the pick.
2. `importSelectedFile` checks owner and project, then the Drive connection's grant: a revoked or ended grant (`canExchange` is false) is refused `connection_revoked` (401) before any Drive call, and no receipt is written, so the last successful exchange stays. It then checks selection expiry and membership. It then reads `files.get` (`id, name, mimeType, version, modifiedTime, headRevisionId, size, sha256Checksum`).
3. The type must be one that project Files already stores:
   - Google Docs and Google Sheets, exported as PDF;
   - PDF, PNG, JPEG or WebP, downloaded.

   Anything else is refused with `unsupported_format` and the accepted list. The limit is the Files limit, 25 MiB (`too_large`). CSV or text exports would need Files to accept those types, which is #152's decision.
4. **Version:** `rev:<headRevisionId>` when Drive supplies a head revision, otherwise `v:<version>`. A file with neither is refused, because a later change could not be told apart. Identical content can occur in more than one revision. Binary downloads with a Drive SHA-256 checksum must match it. For exports and downloads without a checksum, the service reads metadata for the same selected file again after transfer and checks its identity, type and version before accepting the bytes.
5. **Re-import:** if this exact version is the file's last applied import, the result is `unchanged`. There is no download and no write, and `lastImport` (version and import time) stays the same. A new Drive version imports again and moves both. A known deleted copy is refused with `target_deleted`. New receipts record the imported content digest, including Docs and Sheets exports. A historical receipt without a digest can use Google’s checksum for a binary file. A historical export without either identity stays unchanged with no reference. When the stored copy is confirmed (a binary file whose checksum `has` finds), `unchanged` also returns that file's `reference` and `name`: nothing is downloaded or written, and attaching a reference the draft already holds is `already`.
6. **Storage:** bytes go to `ProjectFileSink.put`, which returns `{ fileId }`. Every outcome after step 2 is a `scenographist.connect/v1` `ExchangeReceipt`: connector `google-drive`, direction `in`, scope `{ projectId, sceneId: null }`.
7. **Overlapping refreshes:** each receipt's `at` is when its import started (and read Drive's metadata). `lastImport` shows the version of the newest applied receipt by `at`, so a slow refresh of an older revision that finishes last never hides a newer one. The earlier receipts (`previous`) are read before the download and again after it, before anything is written. So of two overlapping refreshes of the same version, whichever finishes first is `applied` and the other is `unchanged` and writes nothing, in either completion order and around a failed refresh and its retry. One file is stored, and the import time shown is the applied one's. The route, when it exists, must pass a live view of its receipt store as `previous`; if two receipts for one version are ever applied anyway, `lastImport` still shows the first one's time.
8. **Revoked while a refresh is pending:** `canExchange` is checked when the import starts. The import accepts a request abort signal and an authoritative grant reader. It checks access again before download and before committing a completed download. Withdrawal or cancellation discards late bytes and preserves earlier receipts. The route remains disabled and its eventual activation requires the live reader and authority-conditioned storage.
9. **Source failure:** a failed download or export, a checksum mismatch, or changed or unavailable metadata on recheck produces a refused `source_unavailable` receipt. The previous import and exchange time remain visible. A new attempt uses fresh metadata for the selected file.
10. **Stored, then the attach was interrupted, or the file was deleted:** the import's receipt is `applied` and the bytes are in project Files, but the draft may not name them. The safe next action is the normal one: pick the same file again.
    - File still in Files, attach interrupted: `unchanged`, no download, no write, and the stored `reference` comes back. Attaching it saves once; a further pick is `already`. Before this fix the reference was `null`, so the draft could not get the file until it changed in Drive.
    - File deleted from Files (attached or not): an import refuses the known missing copy. A later Drive version with those same bytes is also refused. A reference whose file is gone is refused by the draft route (400) and remains missing.
    - Displayed version and time: `lastImport` stays the first applied import of that version. A refused attempt does not move the last successful exchange.
    - Tracking: the private receipt binds the Drive source version to the digest of the stored bytes. Documents stay in Files and do not join the draft.

## Interface with #134 (S03 owns the draft; agreed in #218)

This module stores nothing and adds no draft API. The seam is project Files, as S03 proposed for #218 (`docs/brief-drafts.md` there):

```ts
interface ProjectFileSink {
  put(input: {
    ownerId: string; projectId: string;
    name: string; contentType: string; bytes: Uint8Array;
    source: SourceVersion; // google-drive, modelId = Drive file id, versionId, label, createdAt
  }): Promise<{ fileId: string }>; // SHA-256 of the bytes
}
```

- **Production sink:** `projectFileSink(env, userId)` calls `putProjectFile` (`worker/services/projectFiles.ts`), the same function `POST /api/projects/:id/files` now uses, so storage, names and SHA-256 dedup are one code path. It refuses a put for any other owner; the route checks project ownership before calling it.
- **Draft reference:** the import returns `reference: { kind: "file", fileId }`, exactly what a #218 draft accepts (its schema is strict), and `name` separately for display. A #134 draft holds the reference as it is; drafts never see Drive ids or tokens.
- **Appending to a draft:** `attachToDraft(projectId, reference)` (`client/src/lib/drive-draft.ts`) is the caller. It uses #218's `loadBriefDraft`/`saveBriefDraft` and nothing else: it appends to the loaded draft and saves over its version. On a conflict it reloads and appends again, so another tab's edit is kept. An uncertain save is retried with the same mutation id. A reference already present returns `already` without a write, and a draft holding 6 references returns `full`. A refusal (a document, or an image over the limits) is passed through. Nothing here writes draft storage.
- **Images versus documents:** imported images can become breakdown references. Docs and PDFs stay project files that the brief reads, because the breakdown validator accepts PNG, JPEG and WebP only.
- **Which imports can join a draft:** only PNG, JPEG and WebP images up to 5 MiB. These pass #218's `validateBreakdownReferences`, because they are breakdown model inputs. Imported Docs, Sheets and PDFs stay project files. Putting documents in a draft would mean a separate optional `documents: [{ kind: "file", fileId }]` list that is never sent to the breakdown. Sending documents to the model is a provider and cost decision for the owner.
- **Version and import time:** these live in the Drive receipts (`lastImport`) and Connect state, not in the draft.

## Owner prerequisites (exact list)

1. A Google Cloud project for the app, with:
   - the **Google Picker API** and **Google Drive API** enabled;
   - an OAuth web client whose consent screen adds `https://www.googleapis.com/auth/drive.file` (sign-in stays `openid email profile`);
   - a Picker **API key** restricted to the app's origins;
   - the project's **app id** (project number) for `setAppId`.

   Also complete Google's verification of that scope if Google asks for it.
2. Settings for the Worker: the Picker API key and app id, plus a separate Drive token store decision. That is new secrets and possibly a migration, so it is an owner decision.
3. Done: #134's persisted brief draft (#218, S03) is on `main`, and the project-file storage is extracted as `putProjectFile`/`projectFileSink`.
4. A real acceptance run in a test Google account:
   - one folder holding two documents;
   - pick only one;
   - show that it imports, and that the other returns 404 with the same `drive.file` token.

**Status on 2026-12-22:** item 1 has not started. The console asked for the organization password again, so the session stopped before listing any project. No API, scope, OAuth client or key was created or changed. Still needed, in this order:

1. Find the project behind the current sign-in client and confirm its scopes are exactly `openid email profile`.
2. The owner chooses a new or an existing project for the Picker. A separate project is recommended, so the sign-in consent screen does not change.
3. The owner supplies the app origin. The redirect URI follows once the route is built.

## Local end-to-end fixture

`worker/test/drive-draft-integration.test.ts` runs with the feature off and touches no Google service. A fake Picker selection and a fake Drive client with synthetic bytes feed the real Files storage and the real draft route, through the browser's `attachToDraft`. It covers:

- an authorized image becomes the strict `{ kind, fileId }` reference, and a reopened draft lists it `ready` under the project Files key;
- a duplicate import is `unchanged` with no download and returns the stored reference (attach: `already`), and the same bytes under a new Drive revision dedup to the same file. The draft is not rewritten;
- a deleted earlier file: a new Drive image still attaches, and the old reference stays `missing` (#221's carry-through);
- re-picking the same revision after deletion leaves the draft reference missing and writes no file;
- an attach interrupted after the import stored the file (the draft save never sent): the same pick is `unchanged`, returns the stored reference without a download, the attach then saves once and a third pick is `already`; `lastImport` keeps the first time;
- an `unchanged` reference whose file is deleted before the attach: the draft route refuses it (400) and the draft stays empty, so a deleted copy is never shown `ready`; the next pick refuses the deleted copy;
- an unrelated brief edit after an attach keeps the reference `ready`; a re-pick after it is `already` with no new version;
- after the user discards the draft, the project file remains: a re-pick is `unchanged`, returns the reference, and the attach creates the fresh draft with it once, at whatever version the route returns (S03's #305 discard is on main);
- an attach that loaded the draft before a discard and saves after it is refused on the discarded version, reloads, and creates a fresh draft holding only the reference: the discarded brief text is not revived;
- after a delayed attach into another project is refused, returning to the first project and re-picking gives the same reference, attached once;
- an attach of project A's file run against project B (the user navigated away) is refused (400): B's draft is not created and A's file is untouched;
- an interrupted attach followed by file removal leaves the file and reference absent, including when Drive returns a newer version with the same bytes;
- the user's own uploads (an asset and a project file) stay in the draft, and an unrelated project file (a PDF rider) is untouched and never added;
- a save whose response was lost is replayed with the same mutation id: one version, one reference;
- a stale revision: another tab saves between load and save, the attach conflicts, reloads and keeps both edits;
- a same-folder unselected file is refused `not_selected` with no Drive call and is never stored;
- a selected Google Doc is exported and stays a project file. The draft refuses it (400).
- the selected file changing in Drive after its first import, comparing revision, stored bytes, project-file id, `lastImport` and the draft reference before and after:
  - same bytes, new revision: the new version and time are shown; same file id and bytes; the draft is unchanged;
  - new bytes, new revision: a second project file; the first file's bytes are untouched; attaching **appends**, so the draft resolves to both the old and the new file (the owner chose append, below);
  - a failed refresh, then retry: `source_unavailable`, nothing stored, shown version and draft unchanged; the retry applies and stores the new bytes.
- overlapping refreshes, with downloads held open and released in reverse order:
  - successive revisions: the newer revision is shown though the older refresh finished last; both byte sets are kept; the draft is untouched;
  - the same revision twice, finishing in either order: the first to finish is `applied`, the other `unchanged`; one file; the import time is the applied one's; a later sequential refresh is `unchanged`;
  - the same revision after a failed refresh: the retry and an overlapping refresh apply once (receipts: applied, refused, applied, unchanged), one file;
  - a grant revoked mid-refresh: an otherwise successful download is refused before storage, with `connection_revoked`. The next refresh makes no Drive call. A cancelled selection also discards late bytes.

**Owner decision (replacement semantics), decided 10 December 2026: keep both (append).** When a venue file changes in Drive and is imported again, the draft keeps its reference to the earlier copy and gains the new one; the user removes the old reference by hand. New private receipts bind the Drive source version to the imported content digest. The append behavior remains in place. Drive token storage (prerequisite 2) is still open, by the owner's choice, until the Google project exists.

`client/src/lib/drive-draft.test.ts` covers the uncertain retry, a new draft, a full draft, repeated conflicts and refusals.

## Outstanding (owner-gated)

These cannot run from a session:

- prerequisites 1, 2 and 4 above;
- the live Picker launch and the Drive OAuth grant (signup with `drive.file`), with tokens stored per prerequisite 2;
- the connected-account run in prerequisite 4.

Sign-in stays `openid email profile` (`worker/test/google-signin-scope.test.ts`), and `DRIVE_IMPORT_ENABLED` stays `false` until that run passes.

When all four exist, the remaining work is: the token exchange and refresh for the Drive grant, a Picker launch in the brief form, one route using the authoritative grant reader and abort signal, staging into trusted quarantine and committing under the current authority and deletion policy. The Connect catalogue can report availability after the owner acceptance run.
