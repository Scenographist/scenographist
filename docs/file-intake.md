# How files get into storage (#363)

[`policy/storage-writes.json`](../policy/storage-writes.json) lists every place the Worker writes a file to R2. An entry is either `outside`, where bytes come from a person, a rendering host or a provider, or `app`, where the Worker made the bytes itself. Each `outside` entry records who owns the file, which types are accepted, what is checked and which constant sets the size limit.

`scripts/ci/storage-writes.test.mjs` compares the list with the source. Adding, moving or removing a write without changing the list fails CI, and so does changing a size limit in only one place. The test finds writes by reading the code, so it needs the bucket's variable name to contain "bucket".

## What an upload must pass

`POST /api/assets` and `POST /api/projects/:id/files`:

- accept only the types in `worker/lib/uploadContent.ts`;
- stop reading at 25 MB, whether or not the request declares a length;
- answer 415 and store nothing when the file does not begin as its declared type must.

`application/octet-stream` accepts any bytes.

## Scanning before a file is available

Built and **switched off**. No scanner is approved, and nothing here chooses one.

| Setting | Meaning |
| --- | --- |
| `FILE_SCANNING` | unset or `off`: no scan, as today. Any other value turns scanning on |
| `FILE_SCANNER` | service binding to a private scanner Worker |
| `FILE_SCANNER_ID` | the exact name the scanner must answer with, including its version |

With scanning on, `POST /api/projects/:id/files` and the Drive import keep the file in private quarantine, send its bytes to the scanner, and copy it to the project only after a clean answer for those exact bytes. The scanner gets the bytes alone: no name, project or account.

- **Rejected:** 422, and the file is never listed or served. Sending it again does not scan it again.
- **No scanner, an outage, a timeout or an unclear answer:** 503, and nothing is added. Sending the same file again retries, up to three times. After that a new `FILE_SCANNER_ID` is needed.
- **Other upload routes** (`POST /api/assets`, splat scans) have no quarantine yet, so they answer 503 while scanning is on.
- **Not covered:** files stored earlier, generated files and files from rendering hosts are not scanned. Quarantined copies are not deleted; how long to keep them is an owner decision.

The scanner receives `POST /v1/scan` and answers `{ "contentValid": true, "clean": true, "verifier": "<FILE_SCANNER_ID>", "detectedMediaType": "image/png" }`. The detected type must equal the declared one.

## What this does not do

- **No malware scan.** Every entry says `"scanned": false`. The quarantine code in `worker/services/project-quarantine.ts` can hold a file until a scanner answers, but no route uses it and no scanner is approved.
- **No full decoding.** The upload check reads headers only. A file that passes can still be damaged or harmful.
- **No unpacking.** None of these entry points opens an uploaded archive.
- Files stored before this check are not checked again.
