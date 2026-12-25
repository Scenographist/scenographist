# Worker test qualification, 25 December 2026 (SCENO-INT-26, #606)

What the Worker tests run and what they would notice, at `ba5a7664`. That is the
first version of #1055: `main` at `c6376331` with #1014, #1020, #1026, #1051 and
#1052. These are local runs, not CI steps, and no CI threshold depends on them.
Both ran in a clean checkout of that commit, and both reports read back as valid
for it.

## What ran

| | `a182cc46` with #1003 and #971 | `ba5a7664` |
|---|---|---|
| Test files, tests | 231, 2,792 | 234, 2,861 |
| Failed, skipped, never collected | 0, 0, 0 | 0, 0, 0 |
| Routes that succeed in a test | 219 of 229 | 227 of 230 |
| Routes only refused or failing | 6 | 3 |
| Routes never requested | 4 | 0 |

The three that never succeed refuse on purpose: `GET` and `DELETE /api/mcp`
answer 405, and `POST /api/animate` has no video provider. 13 routes succeed only
in `access-matrix.test.ts`, which checks who may call them and not what they do.

The route list comes from the running app, so routes registered from constants or
lists are in it too.

| Source, at `ba5a7664` | Files loaded | Functions | Statement lines |
|---|---|---|---|
| `worker` and `shared` | 334/346 | 5,161/5,577 (92.5%) | 18,214/19,649 (92.7%) |
| of which `worker` | all but 3 | 2,196/2,365 (92.9%) | 9,148/9,557 (95.7%) |

In sign-in, sessions, bearer tokens, review links, media access and the storage
limit, every function runs. The exception is `requireTier` in
`middleware/auth.ts`, which nothing uses. In billing, five functions with a name
or a callback never run in `billing-checkout.ts` and `stripe.ts`, among them
`getSubscription` and `getCheckoutSession`.

## What the tests would notice

One comparison or value is changed at a time in a guard, and its tests run again.
This table was measured at `a182cc46` with #1020.

| Guard | Changes | Noticed | Left |
|---|---|---|---|
| `services/storage-limit.ts` | 5 | 5 | none |
| `lib/scene-media-access.ts` | 8 | 8 (7 before #1020) | none |
| `middleware/auth.ts` | 8 | 7 with #1020 | `requireTier`, unused |
| `middleware/admin.ts` | 9 | 8 | the other-site check. The general sign-in check refuses the same request first |
| `auth/oauth.ts` | 7 | 6 | changes nothing observable |
| `services/stripe.ts` | 10 | 6 | two change nothing observable; one moves the 300-second limit by its exact last second; one makes an imported key exportable |

**Five faults that got through.** An independent second set of 26 changes, in
other files too, was noticed 21 times. The other five were real gaps. #1051 adds a
test for each, and at `ba5a7664` each change fails exactly one test:

| Guard removed | Now fails |
|---|---|
| A sign-in code is tied to its redirect address | "refuses a code presented with another of the client's redirect URIs" |
| A refresh token expires | "refuses an expired refresh token and issues nothing for it" |
| A checkout belongs to this customer | "replaces a completed checkout only once this customer's own subscription has ended" |
| The old subscription has ended | the same test |
| A webhook is not dated in the future | "rejects a valid signature with a timestamp in the future" |

## Bad reports

| Report | Result |
|---|---|
| A test file or test recorded twice | refused |
| No test file, or no route list | refused |
| A file with no test, or with every test skipped | partial, and the file is named |
| A tracked file that was not collected | partial, and the file is named |
| Altered totals or rows | refused |
| From another commit | refused with `--commit` (#1020); before, `--verify` called it valid |

## Limits

- Running a line is not checking it. The changes above cover a few guards only.
- Counts can differ slightly between runs, so no exact threshold is set.
- Providers are stubs. Nothing here shows a live Stripe, Google or X sign-in.
- #1055 changed again after `ba5a7664`: one more iteration test, and evidence
  tools. No Worker or shared source changed, so the totals can only rise.
- #606 also needs the measured code on `main`.

## Rollback

Delete this page. Nothing reads it.
