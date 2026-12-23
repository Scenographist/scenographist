# Operations console

The console at `/admin` (issue #129). It shows what `/api/admin/*` returns
(#126 grant, #127 telemetry, #128 overview API). Its only state-changing
actions are granting and revoking operator access on the grants view (#130).

## Access

- The server decides. Every `/api/admin/*` request is refused for a session
  that is not a granted operator signed in with Google.
- The client only hides the entry points: the "Operations" sidebar item and the
  palette command "Open Operations" appear when `GET /api/auth/user` returns
  `isSuperAdmin: true`. Opening `/admin` directly is always possible; the page
  then shows what the server answered.
- `401`, `403` and, for collections, `404` are shown as "You do not have
  operator access". Once refused, the page requests nothing further and offers
  no Retry.

## Views

| Path | Source | Shows |
| --- | --- | --- |
| `/admin` | `GET /api/admin/overview` | One card per section: API, Queue, Providers, Usage, Storage, Exports, Sign-in, Connectors |
| `/admin/incidents/:correlationId` | `GET /api/admin/incidents/:id` | One API error with its linked job or export |
| `/admin/audit` | `GET /api/admin/audit` | Audit entries; filters for actor user id, action, from and to; "Load more" follows `nextCursor` |
| `/admin/grants` | `GET /api/admin/grants`, `POST /api/admin/grants`, `POST /api/admin/grants/:userId/revoke` | Operator grants by user id; a form to grant access by user id and a Revoke action per active grant, each with a required reason |

## Granting and revoking

- Both requests are same-origin `fetch` calls with a JSON body
  (`Content-Type: application/json`). The server refuses a state change with a
  missing or foreign `Origin` (403) or any other body type (415).
- A refusal is shown with the server's message and correlation id, for example
  "The user must exist and have a linked Google identity" (400), "This user
  already has an active grant" (409) or "The last usable grant cannot be
  revoked" (409). A 401 shows the access-denied state.
- After a change the grants list and the audit history are fetched again.

## Reading a card

- **Status** is a word (`ok`, `degraded`, `unavailable`) beside a dot. The dot
  is decoration.
- **Freshness** is "as of" a relative time; the absolute UTC time is in the
  title and in the text read by assistive technology.
- **unavailable** shows the server's reason and no figures. A section the
  server left out, sent without data or sent with an unknown status is shown
  the same way. A missing source is never shown as zero.
- **degraded** keeps its figures and shows the reason.
- **stale** marks a section whose `asOf` is more than 5 minutes old.
- **recovered** marks a section that was not `ok` in the previous load and is
  `ok` in this one. It clears on the next refresh.
- A value the server reports as `null` is said in words ("no samples",
  "nothing queued", "not measured").

## Refresh

- "Refresh" reloads the overview. The palette has "Refresh Operations
  overview" while the overview is open.
- The overview reloads every 60 s while the tab is visible. A hidden tab does
  not request; when it is shown again after missing a refresh it loads once.
- If a refresh fails, the last loaded figures stay on screen under a notice
  with the HTTP status, the correlation id when the server sent one, and Retry.

## Incidents

Recent API errors link to the incident by correlation id. An id from an error
body can be opened with the "Correlation id" form on the overview. An unknown
id shows a not-found state. Focus moves to the incident heading on opening and
back to the originating link on "Back to overview".

## Privacy

The console renders only the fields of the API contract: user ids, never
addresses. Text from the server passes through `safeText`
(`client/src/components/admin/api.ts`), which withholds anything shaped like an
address.

## Files

| Piece | File |
| --- | --- |
| Page and view switch | `client/src/pages/admin.tsx` |
| Response types, fetch helper, formatting | `client/src/components/admin/api.ts` |
| Shared states and display parts | `client/src/components/admin/parts.tsx` |
| Overview, incident, audit, grants | `client/src/components/admin/overview.tsx`, `incident.tsx`, `audit.tsx`, `grants.tsx` |
| State tests with fixture responses | `client/src/pages/admin.test.tsx` |
| Denied-access browser case | `tests/e2e/admin-console.spec.ts` |
