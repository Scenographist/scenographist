# Access matrix (#545)

Who may call each Worker route, checked against the running router by
`worker/test/access-matrix.test.ts`. The table itself is the `ACCESS` constant in
that file; this page explains it and says what it does not prove.

## Classes

| Class | Who is answered |
| --- | --- |
| `public` | Anyone: sign-in, health, public prices, OAuth discovery |
| `own-credential` | No session; the handler checks a signature, OAuth code, fleet node key or the readiness check's shared secret itself |
| `link-token` | The holder of a live review link, or of a live [package link](package-links.md) while those are turned on |
| `bearer` | The holder of an API token, on `/api/mcp` only |
| `signed-url` | The holder of a signed file URL, on `/api/host-files/` and `/api/package-downloads/` only |
| `runner-key` | The registered package checker, on `/api/validation-runner/` only, for a package whose owner asked for a check |
| `node-key` | The fleet node holding the lease on the named attempt, on `/api/fleet/v1/attempts/` only; test environment only |
| `admin` | A super admin's session |
| `session` | Any signed-in user, answered from their own records |
| `owner` | The owner of the record named in the path, nobody else |

**Adding a route:** give it a class in `ACCESS`. The test fails until you do. An
`owner` route also needs a fixture path, and a valid body if it takes one, in
`ownerPath` and `ownerBody`.

## What is checked

| Area | Check | Expected |
| --- | --- | --- |
| Coverage | Every registered route has a class; every class names a real route | exact match |
| Anonymous | Every `session`, `owner` and `admin` route except logout, with no session | 401 |
| Wrong credential | The same routes with an API token instead of a session | 401 |
| Another user | Every `owner` route with the owner's real ids and a valid body | 404 (403 for a raw asset key); no owner data in the answer; no stored row or object changed; nothing queued |
| Control | The same requests sent by the owner | never the other user's answer |
| Lists and counts | Every `session` read, plain and filtered by the owner's ids and text | no owner data; counts of own records only |
| Borrowed ids | The owner's ids after an own parent, or in a request body | refused or empty; nothing stored |
| Borrowed asset key | The owner's key put in another user's scene, or planted in a stored take | refused on write; not served by review; not copied by export |
| Media | Range, conditional and download reads | owner 206; others refused without an ETag |
| Identical bytes | One file in two projects and two accounts | each copy is read and deleted on its own |
| Session end | A cached asset read after logout | 401, not 304 |
| Review link | Expired or revoked while open | page, comments, asset, cached asset and new comments all refused |
| Queued work | A scene deleted while its export is queued | no file written; package gone |
| Recently deleted | The owner's project, then the scene, deleted and restored | the owner gets 404 on every route of it, its review link and API token read nothing, no list names it (the owner's token and connection lists still name a scene, so they can be revoked, and a work session stays readable without its scene); restored, every record is as it was |

"No owner data" means the answer holds none of the owner's marker text, account
id, email, API token, review token or storage prefix.

## Beyond routes (#1372)

| Where | Check | Test |
| --- | --- | --- |
| Queue messages | A message that names another user's job, scene, object or file is dropped before any provider call or write. A replayed one changes nothing | `queue-tenancy.test.ts` |
| Storage keys | Every key starts in `worker/lib/storage-keys.ts`. A key written by hand fails CI | `scripts/ci/tenant-writes.test.mjs` |
| Database changes | An update or delete on a table with a `user_id` names the user, or is listed with its reason in `policy/unowned-writes.json` | `scripts/ci/tenant-writes.test.mjs` |
| Planted marker | Two users do the same work: every model, provider, package kind, publication, review link and list. Neither one's marker, id or email is in the other's answers, stored files and rows, queue messages or model input | `tenant-marker.test.ts` |

The two scans read source text. They do not follow a key or a statement that is built in
another file under a new prefix or name. The marker test does not read text inside a
compressed PDF, and does not yet run against the shared context builder (#1377), which
does not exist.

## Not covered

- **Editor, reviewer-member and removed-member roles.** The product has no shared
  projects: a record has one owner. `project-media-policy.ts` describes those roles,
  but no route uses it. Those rows of #545 are **not run** until shared membership
  is designed.
- **Provider runs.** No provider is configured in tests, so for generation, split,
  world, image-layout and hosted breakdown routes the owner control ends at "not
  configured". Authorization runs before that point.
- **Socket already open when a link ends.** Tracked in #480.
- **Logs and audit rows** are not searched for keys or tokens here. Error bodies are.
- **A deployed Worker.** This runs against local emulation with synthetic data, so it
  says nothing about the live service's configuration.

## Run it

```bash
npx vitest run worker/test/access-matrix.test.ts worker/test/queue-tenancy.test.ts worker/test/tenant-marker.test.ts
node --test scripts/ci/tenant-writes.test.mjs
```

It makes no network request: `fetch` is replaced with one that fails, and queue
messages are held in memory. The rate limiters are left out because the matrix
sends more requests a minute than they allow; they have their own tests.

## Rollback

The access matrix is test and documentation only. Reverting #1372 also removes the check
that a queue message fits its stored job; stored files keep the same names either way.
