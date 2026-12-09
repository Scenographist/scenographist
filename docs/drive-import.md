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
3. The type must be one of:
   - Google Docs, exported as `text/plain`;
   - Google Sheets, exported as `text/csv`;
   - PDF, plain text or CSV, downloaded.

   Anything else is refused with `unsupported_format` and the accepted list. The limit is 5 MiB (`too_large`).
4. **Version:** `rev:<headRevisionId>` for binary files and `v:<version>` for Google formats. Both are immutable, so the same file content always gives the same version id.
5. **Re-import:** if this exact version is the file's last applied import, the result is `unchanged`. There is no download and no write, and `lastImport` (version and import time) stays the same. A new Drive version imports again and moves both.
6. **Storage:** bytes go to `DraftSink.attach`, which returns `{ key }`. Every outcome after step 2 is a `scenographist.connect/v1` `ExchangeReceipt`: connector `google-drive`, direction `in`, scope `{ projectId, sceneId: null }`.

## Interface with #134 (S03 owns the draft)

This module stores nothing and adds no draft API. #134 implements one function over its own draft storage:

```ts
interface DraftSink {
  attach(input: {
    ownerId: string; projectId: string;
    name: string; mimeType: string; bytes: Uint8Array;
    source: SourceVersion; // google-drive, modelId = Drive file id, versionId, label, createdAt
  }): Promise<{ key: string }>;
}
```

The returned `{ key, name }` is the shape of an entry in the proposed draft's `references`. The draft can keep `source.versionId` and the receipt's `at` beside it, to show "version · imported at". Where the key lives, the ownership checks on the draft and its CAS on `updatedAt` stay with #134.

## Owner prerequisites (exact list)

1. A Google Cloud project for the app, with:
   - the **Google Picker API** and **Google Drive API** enabled;
   - an OAuth web client whose consent screen adds `https://www.googleapis.com/auth/drive.file` (sign-in stays `openid email profile`);
   - a Picker **API key** restricted to the app's origins;
   - the project's **app id** (project number) for `setAppId`.

   Also complete Google's verification of that scope if Google asks for it.
2. Settings for the Worker: the Picker API key and app id, plus a separate Drive token store decision. That is new secrets and possibly a migration, so it is an owner decision.
3. #134's persisted brief draft on `main`, with a `DraftSink` implementation.
4. A real acceptance run in a test Google account:
   - one folder holding two documents;
   - pick only one;
   - show that it imports, and that the other returns 404 with the same `drive.file` token.

When all four exist, the remaining work is: the token exchange and refresh for the Drive grant, a Picker launch in the brief form, one route calling `importSelectedFile`, and switching the Connect catalogue entry to available.
