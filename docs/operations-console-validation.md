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

## Keyboard and accessibility

Existing native links/buttons and Tab/Enter remain usable. Incident entry
focuses its heading; returning to overview restores the incident link (or its
recent-errors heading if the record is no longer listed). The shared command
registry provides Open Operations / Refresh Operations overview and the added
Focus audit filters, Clear audit filters and Refresh audit history commands.
These are palette commands, with no new global letter bindings. Denied views
unregister the operations commands, and the refreshed role hides Open Operations.

The existing desktop sidebar is now labelled as the **Workspace** navigation
landmark. This semantic-only change fixes the default axe `region` finding
without changing its appearance or the mobile sidebar dialog. Default browser
axe runs retain all rules and include the whole page at 1440×900 and 390×844.

## Reproduction

Use Node 22 and the existing disposable local Worker runner:

```sh
npm run check
npm run test:client -- client/src/components/admin/read-only.test.tsx client/src/pages/admin.test.tsx --maxWorkers=2
npm run test:client -- --maxWorkers=2
npm run test:worker -- worker/test/admin.test.ts worker/test/admin-safeguards.test.ts worker/test/auth.test.ts worker/test/telemetry.test.ts --maxWorkers=2
SCENOGRAPHIST_E2E_PORT=50600 npm run test:e2e -- tests/e2e/admin-readonly.spec.ts tests/e2e/admin-console.spec.ts --trace on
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
