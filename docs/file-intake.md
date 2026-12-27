# How files get into storage (#363)

[`policy/storage-writes.json`](../policy/storage-writes.json) lists every place the Worker writes a file to R2. An entry is either `outside`, where bytes come from a person, a rendering host or a provider, or `app`, where the Worker made the bytes itself. Each `outside` entry records who owns the file, which types are accepted, what is checked and which constant sets the size limit.

`scripts/ci/storage-writes.test.mjs` compares the list with the source. Adding, moving or removing a write without changing the list fails CI, and so does changing a size limit in only one place. The test finds writes by reading the code, so it needs the bucket's variable name to contain "bucket".

## What an upload must pass

`POST /api/assets` and `POST /api/projects/:id/files`:

- accept only the types in `worker/lib/uploadContent.ts`;
- stop reading at 25 MB, whether or not the request declares a length;
- answer 415 and store nothing when the file does not begin as its declared type must.

`application/octet-stream` accepts any bytes.

## Storage limit per account (#580)

`ACCOUNT_STORAGE_LIMIT_BYTES` sets the most bytes one account may store. It is unset, so there is no limit until the owner chooses one. With it set, the three upload routes, saved project estimates and the Drive import answer 413 when a file does not fit. A value that is not a positive whole number refuses all uploads. Generated files count towards the total but are never refused. Uploads at the same moment count each other, so together they cannot pass the limit. Each upload lists the whole account first, so uploads get slower for an account with many thousands of files.

`GET /api/account/storage` answers with the same count and limit: `usedBytes`, `limitBytes` (null when there is none), `byCategory` (`uploads`, `images`, `generated`, `exports`, `estimates`, `other`) and `asOf`. Chat images share one folder, so `images` holds uploaded and generated ones. Files are counted in storage each time. There is no saved total that could drift.

## What this does not do

- **No malware scan.** Every entry says `"scanned": false`. The quarantine code in `worker/services/project-quarantine.ts` can hold a file until a scanner answers, but no route uses it and no scanner is approved.
- **No full decoding.** The upload check reads headers only. A file that passes can still be damaged or harmful.
- **No unpacking.** None of these entry points opens an uploaded archive.
- Files stored before this check are not checked again.
