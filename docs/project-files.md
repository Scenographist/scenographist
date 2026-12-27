# Project files and reusable uploads

Files uses the authenticated, owner-scoped project asset API introduced in #173
for #152. No database migration is required: metadata and original bytes live in
R2 under `users/{userId}/projects/{projectId}/files/{sha256}`. These keys are
resolved on the server; the browser receives an authenticated relative URL.

| Request | Result |
| --- | --- |
| `GET /api/projects/:id/files` | Saved `ProjectFile[]`, including an empty array for a new project |
| `POST /api/projects/:id/files` | Raw bytes, `Content-Type`, percent-encoded `X-Filename`; 201 for a new asset, 200 for identical bytes already in this project |
| `GET /api/projects/:id/files/:fileId` | Original bytes; `?download=1` requests an attachment |
| `DELETE /api/projects/:id/files/:fileId` | 204 after removal |

A sound is added through its own route, because it also needs versions and a
record of rights: [Sounds of a project](spatial-sound.md#sounds-of-a-project-1113).
Its WAV is then listed here like any other file.

All routes check project ownership before accessing assets. Another user's project
or file returns 404. File IDs are lowercase SHA-256 hex, scoped to the owner and
project. Renaming the same bytes during a retry does not create another asset;
the original saved metadata remains authoritative.
Downloads use `Cache-Control: private, no-store` so an account change in the same
browser cannot reuse an earlier authenticated response and bypass that check.

The project file limit is 25 MiB per asset. The current picker accepts PNG, JPEG,
WebP, GIF, PDF, STL and GLB. Empty bodies, unsupported declared content types,
invalid declared lengths, length mismatches and oversized streams are refused
before hashing or writing R2. Unknown-length bodies are read only up to the byte
limit, then cancelled. Accepted content types are not a claim that the file has
been fully decoded or validated for every downstream consumer.

## Client integration, including #134

Use `uploadProjectFile` from `client/src/lib/project-file-upload.ts` rather than
duplicating the XHR protocol:

```ts
const controller = new AbortController();
const receipt = await uploadProjectFile(projectId, selectedFile, {
  signal: controller.signal,
  onProgress: loadedBytes => updateProgress(loadedBytes, selectedFile.size),
});
// receipt.file is a validated ProjectFile; receipt.duplicate identifies HTTP 200.
// controller.abort() cancels an active browser transfer.
```

The helper sends the original `File`, includes session credentials, escapes the
filename header, checks the receipt's project, size, hash ID and relative URL,
and detaches listeners after settling. Its default timeout is five minutes and
can be overridden with a positive `timeoutMs`. It does not retry automatically.
Use the exported picker accept string and content-type helper where appropriate.
Files also offers a separate `capture="environment"` camera input; the browser
and operating system decide whether to show a camera or a file picker.

Handle `ProjectFileUploadError.kind` and `mayHaveCommitted`. Cancellation, timeout
or connection loss after sending do **not** prove that the server rolled back:
it may already have saved the complete file. Refetch the project's list and let
the user retry the **same File**. Its content hash yields one saved asset even
when the previous response was lost. Ignore callbacks from settled transfers;
abort active controllers on unmount. An invalid success receipt is an uncertain
outcome, not confirmation that saving failed.

Files keeps failed selections in its mounted queue for retry and remembers the
project in the URL/local storage. Reopening lists saved assets from R2. Unfinished
local `File` selections do not survive navigation/reload; users must select those
files again. This is not a resumable/chunked upload protocol or an offline queue.
There is no HEIC conversion or guarantee of physical-device camera compatibility.

For #134, drafts can retain `{ projectId, fileId }` after a successful receipt.
The existing breakdown reference API expects owner-scoped **R2 keys**, not project
file URLs or hashes alone. An integration must recheck project ownership on the
server and resolve the project file key; never treat a client-supplied URL as a
trusted storage key. Then apply the existing breakdown reference checks separately:
PNG/JPEG/WebP only, at most 5 MiB each and 15 MiB total, owner binding, unique
references and matching signatures. The broader Files allowlist/25 MiB limit does
not authorize GIF/PDF/CAD or larger images as model input. Provider permission and
cost gates remain in that workflow. This document supplies the upload contract,
not a completed #134 draft/reference UI or permission to call a model.

### Unconfirmed uploads in Files (#158, owner decision D8)

Retry stays in memory: the bytes of a pending upload are never kept on the
device. Each queue item belongs to the project it was started in; the queue
shows only the chosen project's items, and other projects with unconfirmed
uploads are named with a link to open them, so Retry can never write to
another project. While anything is unconfirmed, leaving the page asks first.
The names and sizes (not the bytes) of unconfirmed uploads are kept in this
tab's `sessionStorage`; after a reload Files names them, each with its size so
equal names stay distinct, and asks for them to be uploaded again. The notice
has no Retry: the bytes are gone. Unreadable or unavailable storage is ignored;
the before-unload warning still applies. A name is dropped once a file with the same name and size is
listed, when dismissed, or when its project is not one this account owns.

## Validation and integration

Worker tests cover truncated/errored/oversized bodies, same-content retries,
reopening, deletion and cross-user 404. Client tests use deterministic synthetic
XHR receipts to cover progress, abort, timeout, stale events, validation and
post-commit response loss. Chromium tests use the disposable local Worker/D1/R2
and synthetic PNG-marked bytes: pre-Worker interruption, post-R2 response loss,
cancellation, retry, byte identity, reopening and account isolation. Synthetic
bytes test transport; they are not real photo-decoder or camera evidence.
An additional Chromium regression warms a file in the browser cache, switches to
a synthetic second account, and verifies that both browser and fresh API reads
return 404. It uses no route interception, which would disable browser caching.

This follow-up depends on #173. S08's #190 owns the filter-strip tab/panel
accessibility changes and composes separately. Physical phone camera/picker,
software-keyboard and spoken assistive-technology evidence remains tracked in
#147. No production deployment, external asset, provider call or paid resource
is required for these tests.
