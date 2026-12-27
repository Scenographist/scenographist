# Taking an account's data away (#1118)

**Status: built, not deployed.** There is no screen yet.

| Route | Answer |
| --- | --- |
| `GET /api/account/export` | The links: `records.url`, and `files`, a list of `url`, `files` and `bytes` |
| `GET /api/account/export/records` | A ZIP with one JSON list for each kind of record |
| `GET /api/account/export/files?…` | A ZIP with up to 400 files or 1 GB. Use the links as given |

Only the signed-in owner can open them. The two downloads share the generation rate limit.

**Nothing is stored.** Each ZIP is made while it is downloaded. So there is no copy to expire, no queue
job and no table, and the archive shows what is stored at that moment. An earlier plan had a stored
archive, made once a day, that expired.

**In it:** the profile, projects, chats, scenes with their history, takes, tasks, breakdowns, jobs, build
sheets, review links and comments, estimates, token and session dates, credits and usage, and every file
under the account's folders. Things in Recently deleted are in it too, with `deleted_at`.

**Left out:** passwords, tokens and session ids, the names of operators, and the tables in `NOT_EXPORTED`
(`worker/services/account-export.ts`), each with its reason. A test fails when a new table names an account
and is in neither list. Also left out: private copies of uploads that wait for a safety check or were
refused by one, and files whose check was withdrawn.

**Limits:**
- Comments that a client left on a review link are included, with the name the client typed.
- If a file is deleted during the download, that ZIP stops and has to be downloaded again.
- An account that waits to be deleted has to cancel first.
