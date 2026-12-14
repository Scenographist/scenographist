# Storage reading freshness (#355)

The merged #367 already shows authenticated identity and measured project usage.
This follow-up keeps those contracts and shared Files queries. It labels the
last successful cached reading, offers an explicit keyboard-accessible Refresh
storage action, warns if a refresh fails while cached data remains, and recovers
without claiming the old total is current. Refresh reloads the owned project
list before its selected Files list; changing/deleting a project switches the
query instead of refreshing a stale scope. No account-wide quota or sync state
is invented. Fractional/unsafe byte values and unsafe totals show no figure.

Fresh local evidence on main9da55ea1624662706e2ef9ff31fec7003d32af68,
macOS arm64/Node22.23.4:

- `npm run check`: four TypeScript targets passed.
- `npm run test:client -- client/src/pages/settings.test.tsx`:14passed; existing
  account-switch, late-response, per-project scope and measured-zero assertions
  retained; new invalid-byte and cached/error/recovery checks pass.
- Existing Settings browser cases pass at1440/390/320, including account/Files
  parity and axe. Initial six-case run:5passed, with the new real-upload case
  corrected to use the existing supported octet-stream type and direct file
  response (no server change to accept an unsupported type).
- `SCENOGRAPHIST_E2E_PORT=4680 npm run test:e2e -- tests/e2e/storage-freshness.spec.ts`:
  1passed,24.2s. Actual disposable-R2 upload/download, Files reload, cached total,
  synthetic503refresh warning, a second actual upload and keyboard retry to the
  real two-file list;390px fits, zero axe WCAG2A/AA/2.1AA/2.2AA violations.

This is local Chromium evidence, not identified-preview/production or physical
phone evidence. #354 retains the deployed Files gate; #147 retains hardware.
No server/schema/migration, File lifecycle or authenticated identity change.

## #514 evidence; owner decision remains pending

The separate `dashboard-project-timing.spec.ts` holds the real project-list GET:
starting before its reply selects a new project; starting after it selects the
latest project in that reply. A short brief makes both observations without
creating a project, scene, run or quote. The case passed in the six-case local
run. The subsequent project-creation behavior follows that explicit selection
in NewSceneSheet; no successful model run is claimed.

No owner decision exists in #514 at inspection. Waiting/disabling until the list
arrives would choose an existing project consistently; intentionally choosing a
new project must be made clear and independent of timing. The current two
behaviors are documented, neither silently selected as the desired default.
Use #514 for its eventual decision and target-environment acceptance; no new
tracker or automatic closing instruction was created.

Final local recheck: all 947 client tests passed (24.81s); all four TypeScript
targets passed. No existing account-switch or cached-query assertion weakened.
