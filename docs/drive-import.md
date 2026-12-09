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
2. `importSelectedFile` checks owner, project, expiry and membership. It then reads `files.get` (`id, name, mimeType, version, modifiedTime, headRevisionId, size`).
3. The type must be one that project Files already stores:
   - Google Docs and Google Sheets, exported as PDF;
   - PDF, PNG, JPEG or WebP, downloaded.

   Anything else is refused with `unsupported_format` and the accepted list. The limit is the Files limit, 25 MiB (`too_large`). CSV or text exports would need Files to accept those types, which is #152's decision.
4. **Version:** `rev:<headRevisionId>` for binary files and `v:<version>` for Google formats. Both are immutable, so the same file content always gives the same version id.
5. **Re-import:** if this exact version is the file's last applied import, the result is `unchanged`. There is no download and no write, and `lastImport` (version and import time) stays the same. A new Drive version imports again and moves both.
6. **Storage:** bytes go to `ProjectFileSink.put`, which returns `{ fileId }`. Every outcome after step 2 is a `scenographist.connect/v1` `ExchangeReceipt`: connector `google-drive`, direction `in`, scope `{ projectId, sceneId: null }`.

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

- **Production sink:** the same storage and dedup as `POST /api/projects/:id/files`, under the owner's project. The route will check project ownership before calling it.
- **Draft reference:** the import returns `reference: { kind: "file", fileId }`, exactly what a #218 draft accepts (its schema is strict), and `name` separately for display. A #134 draft holds the reference as it is; drafts never see Drive ids or tokens.
- **Appending to a draft:** this goes through #218's compare-and-set API (`loadBriefDraft`/`saveBriefDraft`), handling its conflict result. Nothing here writes draft storage.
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
3. #134's persisted brief draft (#218, S03) on `main`. The project-file storage behind `POST /api/projects/:id/files` is extracted into a function the import route can call as its `ProjectFileSink`.
4. A real acceptance run in a test Google account:
   - one folder holding two documents;
   - pick only one;
   - show that it imports, and that the other returns 404 with the same `drive.file` token.

When all four exist, the remaining work is: the token exchange and refresh for the Drive grant, a Picker launch in the brief form, one route calling `importSelectedFile`, and switching the Connect catalogue entry to available.
