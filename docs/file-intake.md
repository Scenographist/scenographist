# How files get into storage (#363)

[`policy/storage-writes.json`](../policy/storage-writes.json) lists every place the Worker writes a file to R2. An entry is either `outside`, where bytes come from a person, a rendering host or a provider, or `app`, where the Worker made the bytes itself. Each `outside` entry records who owns the file, which types are accepted, what is checked and which constant sets the size limit.

`scripts/ci/storage-writes.test.mjs` compares the list with the source. Adding, moving or removing a write without changing the list fails CI, and so does changing a size limit in only one place. The test finds writes by reading the code, so it needs the bucket's variable name to contain "bucket".

Uploads have their own limits. Any other request to the API is refused above 2 MB: 413,
`request_too_large` (`worker/middleware/bodyLimit.ts`). A new upload route has to be named there.

## What an upload must pass

`POST /api/assets` and `POST /api/projects/:id/files`:

- accept only the types in `worker/lib/uploadContent.ts`;
- stop reading at 25 MB, whether or not the request declares a length;
- answer 415 and store nothing when the file does not begin as its declared type must.

`application/octet-stream` accepts any bytes.

`POST /api/projects/:id/sounds` takes WAV only, with the same 25 MB limit. It also reads the format and refuses a compressed, cut short or empty file, or one with more than two channels ([Sounds of a project](spatial-sound.md#sounds-of-a-project-1113)).

## Scanning before a file is available

Built and **switched off**. No scanner is approved, and nothing here chooses one.

| Setting | Meaning |
| --- | --- |
| `FILE_SCANNING` | unset or `off`: no scan, as today. Any other value turns scanning on |
| `FILE_SCANNER` | service binding to a private scanner Worker |
| `FILE_SCANNER_ID` | the exact name the scanner must answer with, including its version |
| `QUARANTINE_RETENTION_DAYS` | whole days to keep refused and unchecked copies. Unset or mistyped keeps them until their project is deleted |

With scanning on, `POST /api/projects/:id/files`, `POST /api/projects/:id/sounds` and the Drive import keep the file in private quarantine, send its bytes to the scanner, and copy it to the project only after a clean answer for those exact bytes. The scanner gets the bytes alone: no name, project or account.

- **Rejected:** 422, and the file is never listed or served. Sending it again does not scan it again.
- **No scanner, an outage, a timeout or an unclear answer:** 503, and nothing is added. Sending the same file again retries, up to three times in all. After that it stays refused, even if the cause was a short outage, until `FILE_SCANNER_ID` changes.
- **`POST /api/assets`** belongs to no project, so it is scanned in memory and stored only after a clean answer. Nothing is kept otherwise, and tries are not counted.
- **Chat attachments** and sketches saved to a project use `POST /api/projects/:id/files`, so they are held and scanned like any project file. A message can only attach a file of its own project ([project-files.md](project-files.md)).
- **Small pictures** (`PUT /api/projects/:id/files/:fileId/thumbnail`, at most 64 KB) are scanned in memory too, and are stored only for a file that may be opened.
- **Splat scans** can be 100 MB, too large to hold in memory, so they answer 503 while scanning is on.
- **Withdrawing a check** (`revokeProjectFile`) stops the project file from being opened, sent to a provider or rendering host, or added again. A job already waiting with that file, or reading it at that moment, ends without being sent; "Retry failed" passes over it. The owner can still see its name and delete it. No screen or route withdraws one yet. Copies already downloaded cannot be recalled. The same bytes in another project, a copy sent through `POST /api/assets`, pictures and models made from the file, and export packages that already contain it stay as they are.
- **A file stored before scanning was on** stays available until someone adds it again. It is then checked once; if it fails, the stored copy is withdrawn too.
- **Not covered:** other files stored earlier, generated files and files from rendering hosts are not scanned.
- **Not measured:** memory. An upload is held in several copies while it is checked. Try a 25 MB file on staging first; a Worker has 128 MB.

### How long a private copy stays

The copy of a clean file is removed once the file is in the project. Deleting a project removes all its copies. An hourly sweep, which also runs while scanning is off, removes what a failure left behind:

| Copy | Removed by the sweep |
| --- | --- |
| Clean project file, but the request then failed | after an hour. Sending the file again stores it without another scan |
| Its project no longer exists | after an hour |
| Refused | after `QUARANTINE_RETENTION_DAYS`. The refusal itself stays, so the same file stays refused |
| Never checked, for example because the scanner was down | after `QUARANTINE_RETENTION_DAYS`. The upload is forgotten too, so sending the file again starts over with three tries |

Private copies count towards the account's storage limit. Sending the same file again does not count it twice. People cannot see or remove a refused copy themselves, so with a storage limit but no retention it takes up their room until they delete the project. **The owner must choose the retention before scanning is turned on.**

One sweep reads up to 40,000 copies and logs a warning if it stops before the end.

The scanner receives `POST /v1/scan` and answers `{ "contentValid": true, "clean": true, "verifier": "<FILE_SCANNER_ID>", "detectedMediaType": "image/png" }`. The detected type must equal the declared one.

## Storage limit per account (#580)

`ACCOUNT_STORAGE_LIMIT_BYTES` sets the most bytes one account may store. It is unset, so there is no limit until the owner chooses one. With it set, the three upload routes, saved project estimates and the Drive import answer 413 when a file does not fit. A value that is not a positive whole number refuses all uploads. Generated files count towards the total but are never refused. Uploads at the same moment count each other, so together they cannot pass the limit. Each upload lists the whole account first, so uploads get slower for an account with many thousands of files.

`GET /api/account/storage` answers with the same count and limit: `usedBytes`, `limitBytes` (null when there is none), `uploadingBytes` (room taken by uploads that are not done, or were cut off less than an hour ago), `byCategory` (`uploads`, `images`, `generated`, `exports`, `estimates`, `other`) and `asOf`. Chat images share one folder, so `images` holds uploaded and generated ones. Files are counted in storage each time. There is no saved total that could drift.

## What this does not do

- **No malware scan.** Every entry says `"scanned": false`. Project files can be held until a scanner answers (above), but that is switched off and no scanner is approved.
- **No full decoding.** The upload check reads headers only. A file that passes can still be damaged or harmful.
- **No unpacking.** None of these entry points opens an uploaded archive.
- Files stored before this check are not checked again.
