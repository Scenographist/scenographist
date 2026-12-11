# Read-only operations console

Refs #129, #126, #128, #149, #150. The console reuses the merged #166 and
#234 implementation and the existing shell/tokens. Private design references
and artboards remain private; owner design review is separate from test results.

## Server integration and display rules

The console reads the existing `/api/admin/overview`,
`/api/admin/incidents/:correlationId` and `/api/admin/audit` endpoints. The
on-demand recovery check uses `/api/admin/recovery`. The sidebar and palette
use the server's role hint; every data request still passes through the real
#126 Google-session / subject-bound grant gate. A client flag or cached response
cannot grant access.
These privileged GET requests use `cache: no-store` so an HTTP response cache
cannot substitute for the new server authorization result.

Cached failures are also withheld until this view's own request settles. An old
403 must not deny a newly authorized session, and a cached recovery refusal must
not trigger a check or denial merely by remounting its on-demand panel.

Every newly mounted view or changed query key waits for a successful server
read before showing cached records. A 401/403 hides the records and denies the
console; the role hint is refreshed so the shell's link and palette agree.
After a successful read in that view, a transient refresh failure may keep its
explicitly dated last response. This preserves useful evidence without claiming
that its collection or refresh succeeded. Recovery refusals also hide old reports.
The read guard changes no server permission, grant or mutation path.

Overview contract v3 remains authoritative:

- `asOf` is query time, not the newest source record. Reports older than five
  minutes are labelled stale. `sourceAsOf` is separately shown as newest data;
  an old job/token record alone is not inferred to mean an outage.
- Missing/unavailable sections show their reason and no figures, even if an
  unexpected unavailable envelope also carries a `data` object.
- Stale API collection has null current-window figures, displayed as **not
  measured**, never zero. A successful measured zero remains zero.
- Recovery is a transition from degraded/unavailable to ok, not a claim based
  on a successful network request alone. Empty successful history is distinct
  from an unavailable source.
- Existing shared private-shape redaction remains applied to displayed text.
  Incident detail uses correlation/job/export IDs, never scene contents or keys.

Audit filters use actor ID, action and local civil times converted to UTC. The
lower bound is inclusive and the upper bound exclusive, matching #128. An
inverted/equal range is refused locally with the correction focused; already
loaded entries remain. Pagination retains all applied filters. Retry after a
failed **history refresh** refetches history; Retry after a failed **next page**
retries that same cursor and retains the prior pages.

Applied audit filters are part of the page address:
`/admin/audit?actor=…&action=…&from=…&to=…`, with times as UTC instants (shown
as local times in the form). Applying a different filter or Clear adds one
history entry; re-applying the same filter adds none. Back/Forward restore the
form and results, reload and a copied link reapply the filter before the first
request, and an unreadable time in a hand-edited address is ignored rather than
sent. Incident detail was already addressable by `/admin/incidents/:id`.

## Keyboard and accessibility

Existing native links/buttons and Tab/Enter remain usable. Incident entry
focuses its heading; returning to overview restores the incident link (or its
recent-errors heading if the record is no longer listed). The shared command
registry provides Open Operations / Refresh Operations overview and the added
Focus audit filters, Clear audit filters and Refresh audit history commands.
These are palette commands, with no new global letter bindings. Denied views
unregister the operations commands, and the refreshed role hides Open Operations.

Busy buttons (Refresh, Retry, Load more, Run/Check again) are `aria-disabled`
while their read runs and ignore activation, instead of native `disabled`: a
focused disabled button drops keyboard focus to the page body in Chromium. When
a Retry succeeds and its alert is removed, focus moves to the view heading
(Overview, Audit history, Incident, Recovery check); a Load more that reaches the
end of history hands focus to the audit entries region. The overview returns
focus to an incident link only when it is reached directly from that incident;
visiting Audit history or Grants in between ends that return.

## Response order

Each read is keyed by its view and filters, so a slower answer to an older
filter or incident never replaces the newest one; returning to that older
filter (Back) reads it again before showing it. Checked in
`admin-response-order.spec.ts` at 1440 and 390 px: a held `action=alpha`
answer released after `action=beta` leaves the two beta rows, its count, the
`?action=beta` address and the field value unchanged; leaving a pending incident
(Back, or opening another incident) ignores its late answer; unavailable audit,
incident and overview-refresh reads recover through Retry with the focus rules
above.

The existing desktop sidebar is now labelled as the **Workspace** navigation
landmark. This semantic-only change fixes the default axe `region` finding
without changing its appearance or the mobile sidebar dialog. Default browser
axe runs retain all rules and include the whole page at 1440×900 and 390×844.

## Acceptance criterion to test map

Evidence dated **10 December 2026**, main `1d0bc38` (includes #288) plus this
change; Chromium, local Worker/D1, synthetic accounts and responses only.

| #129 criterion | Tests | Result on 10 Dec 2026 |
| --- | --- | --- |
| An ordinary signed-in user who opens `/admin` sees the access-denied state and no admin data is requested successfully | `admin-console.spec.ts` ordinary direct entry; `admin-readonly.spec.ts` real case (session switched without remount, held real 403, no cached records); `admin-staging-dryrun.spec.ts` step 7 (`/admin/audit?actor=…` → exactly `GET /api/admin/audit 403`); `admin.test.tsx` "access denied" for every path | pass at 1440 and 390 |
| A section marked `unavailable` renders its reason and never a zero | `admin.test.tsx` "partially unavailable…", "treats a missing section…", "shows stale API collection as not measured…", "moves a measured section through unavailable, stale and recovered…"; `admin-readonly.spec.ts` fixture case (queue 987,654 hidden, reason shown) | pass |
| axe reports no violations at 1440 and 390 px | Full-page default axe at both widths: `admin-readonly.spec.ts` 13 labels; `admin-continuity.spec.ts` 2; `admin-response-order.spec.ts` 4 (audit unavailable/recovered, incident recovered, overview recovered); `admin-staging-dryrun.spec.ts` 5 steps; `admin-console.spec.ts` WCAG tags granted/denied | 0 violations |
| Every state above has a test | denied, loading, partially unavailable, stale, recovered, empty: rows above; failed then retried for overview, audit refresh vs next page, incident; out-of-order and late answers: `admin-response-order.spec.ts`, `admin.test.tsx` "ignores a late incident answer…" | pass |

Scope items: incident by correlation id, audit with filters, keyboard reach
(`admin-continuity.spec.ts`, `admin-response-order.spec.ts`, palette commands in
`admin-readonly.spec.ts`).

Not covered by local fixtures (owner/environment): real Google OAuth sign-in,
deployed telemetry freshness and physical assistive technology.

## Edge states (11 December 2026)

Main `961a9e9`; jsdom unit tests in `admin.test.tsx` "edge states (11 Dec)" and
`admin-edge-states.spec.ts` (Chromium, 1440×900 and 390×844, default full-page
axe, synthetic responses). Four defects found and fixed:

| Case | Before | Now |
| --- | --- | --- |
| Items queued but no oldest wait reported | "nothing queued" beside a non-zero Queued count | "not reported"; "nothing queued" only when nothing is; a real `0` stays "0 s" |
| A refresh adds a newer error above a focused incident link | rows were keyed by position, so the focused link silently pointed at another incident | rows keyed by correlation id; focus stays on the same incident |
| Correlation id containing `%` (with `/`, `?`, `#`) | wouter's `decodeURI` location made the id unreadable, so it was encoded twice and the wrong id requested | the id is read from the address as written; heading, request and Back return are exact |
| The server refuses a later view (a tab press after the session lost its grant) | the focused tab was removed and focus fell to the page body | focus moves to the access-denied heading, only when focus was inside the console |

Already correct and now pinned: stale only past exactly 5 min (5:00 is not
stale); a section without `asOf` says "time not reported" and is not called
fresh or stale; an `asOf` ahead of the browser clock reads "just now" with its
absolute UTC time, never a negative age; one card recovers while another stays
stale, and stale stays labelled while a refresh runs; a late audit page after
the filters changed is not appended; leaving while audit history loads shows
nothing stray; two filters together, one cleared alone, Clear restores the
original rows, with rows either side of midnight UTC; letter shortcuts do not
fire inside console fields; every view sends GET only.

Design dependencies (not changed): the overview's `role=status` line
re-announces "Refreshing…" and a new "Generated …" time on every 60 s refresh;
whether that should be quieter is a design call. Sub-second waits round to
"0 s" because the contract reports whole seconds.

## Staging check (owner-approved operator)

**Where.** The repository has no separate staging environment: the supported
non-production target is the persistent **preview** Worker (`[env.preview]` in
`wrangler.toml`). On 10 December 2026 it is not provisioned: placeholder
account id, empty `PUBLIC_ORIGIN`, no route. Its origin comes only from the
owner-approved steps in [deployment.md](deployment.md#preview-deployment)
(preflight, deploy, `npm run smoke:deployment -- https://OWNER_APPROVED_PREVIEW_ORIGIN production`).
The first operator is created and checked with independent sessions as in
[super-admin.md](super-admin.md#bootstrap-the-first-operator). Run this check
only after both, on that origin.

`admin-staging-dryrun.spec.ts` runs these steps locally with no mocked route and
attaches the evidence fields as JSON. On preview, an approved operator records
the same fields by hand. Use synthetic or non-customer records only.

Roles (record roles, never identities): **A** an account with an active #126
grant, signed in with Google; **B** an ordinary account signed in with no
grant. Fields per step: date/time (UTC), deployed Worker version or commit,
role, address, `/api/admin/*` method and status (DevTools Network), what is
shown, where keyboard focus is, axe violation count where run.

Sanitized evidence: user ids and correlation ids as shown by the console, the
count line, method/status pairs and axe counts. Do not export a HAR or copy
request headers (they carry the session cookie); do not record email
addresses, tokens or screenshots of non-synthetic records.

| # | Role | Action | Expected |
| --- | --- | --- | --- |
| 1 | A | Open `/admin` | Operations sidebar link; every section shows a text status (ok / degraded / unavailable); unavailable sections show a reason and no figures; `GET /api/admin/overview 200` |
| 2 | A | Tab to a recent API error link, press Enter | `/admin/incidents/<id>`; heading "Incident <id>" focused; route, HTTP status, time, duration; `GET /api/admin/incidents/<id> 200` |
| 3 | A | Browser Back | Overview; the same incident link has focus |
| 4 | A | Audit history; type an actor user id and an action; Enter | Address `/admin/audit?actor=…&action=…`; rows match both; count line "N entries shown"; `GET /api/admin/audit?actor=…&action=… 200` |
| 5 | A | Back, then Forward | Back: empty filters, unfiltered history. Forward: both filters, same count as step 4 |
| 6 | A | Reload | Same filters, same count; one `GET …audit?… 200` |
| 7 | B | Open `/admin` (and `/admin/audit?actor=x`) directly | "You do not have operator access"; no Operations link, tables or Retry; one `GET /api/admin/… 403` (401 if the session expired) |
| — | A, B | Overall | Only GET requests to `/api/admin/*`; no other 4xx/5xx |

Stop and report if any figure appears in an unavailable section, if B sees any
record, or if a request other than GET is sent.

| Evidence | Local synthetic (this repository) | Preview, owner-approved operator |
| --- | --- | --- |
| #126 gate, #128 contract, UI states, keyboard, axe at 1440/390 | yes: local Worker/D1, seeded sessions, fixture responses | repeat steps 1–7 |
| Real Google OAuth sign-in and grant bound to that subject | no: sessions are seeded rows | yes |
| Deployed telemetry freshness and real recent errors | no: seeded `request_errors`, fixture sections | yes |
| Physical assistive technology, real devices | no | owner or device session |

## Reproduction

Use Node 22 and the existing disposable local Worker runner:

```sh
npm run check
npm run test:client -- client/src/components/admin/read-only.test.tsx client/src/pages/admin.test.tsx --maxWorkers=2
npm run test:client -- --maxWorkers=2
npm run test:worker -- worker/test/admin.test.ts worker/test/admin-safeguards.test.ts worker/test/auth.test.ts worker/test/telemetry.test.ts --maxWorkers=2
SCENOGRAPHIST_E2E_PORT=50600 npm run test:e2e -- tests/e2e/admin-readonly.spec.ts tests/e2e/admin-console.spec.ts tests/e2e/admin-continuity.spec.ts tests/e2e/admin-response-order.spec.ts tests/e2e/admin-staging-dryrun.spec.ts --trace on
```

The new `admin-readonly.spec.ts` explicitly separates evidence:

| Test path | Source / assertions |
| --- | --- |
| Real access and reads, both widths | Existing synthetic Google-bound session/grant seeded only in disposable local D1; real #126 gate and #128 responses; incident details/focus, actor/action/UTC range, 50+2 cursor pages and GET-only browser traffic. UTC fixture time; records just before the lower bound and exactly at the upper bound are excluded, while a record exactly at the lower bound remains. Dates are relative to the run, not a calendar-year expiry. |
| Cached navigation after a session changes, both widths | Switch to another legitimate ordinary fixture account; hold and then continue the real overview request; no cached records before the real 403, denied state, shell/palette update |
| State fixtures, both widths | Explicit mocked response envelopes for loading, partial/unavailable, stale report/source, recovered, failed refresh/retry, empty audit, invalid range, missing/failed/retried incident |
| Unit regressions | Cached read refusal/failure, changed-key isolation, refresh-versus-cursor retry, recovery denial and invalid filter correction |

`admin-fixture.ts` extracts the existing local-only seed helper. There is no
production test endpoint, authorization bypass or first-operator provisioning
path. The new read-only browser cases make no privileged POST. The existing
grant/revoke browser case remains an unchanged regression for the current
implementation; new #130 remediation actions and decisions stay with S03.

PR #248 owns billing configuration-versus-verification semantics. This change
does not reimplement its capability fields or billing rows; composition is
validated independently. This work makes no schema/migration, provider,
production or infrastructure provisioning change and initiates no paid call.
Real OAuth, deployed telemetry and physical assistive-technology/device testing
remain owner/environment acceptance, not claims inferred from local fixtures.
Rollback is the previous client build.
