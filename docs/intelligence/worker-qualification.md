# Worker test qualification, 25 December 2026 (SCENO-INT-26, #606)

What the Worker tests run and what they would notice, on `main` at `a182cc46`.
These are local runs, not CI steps, and no CI threshold depends on them. The
tools and tests were not on `main` yet, so they were merged in for the run:

- #1003, source coverage in workerd;
- #971, a file whose tests were all skipped makes a report partial;
- #1020, the missing security tests. It was used for the routes and marked rows only.

## What ran

| | At `a182cc46` with #1003 and #971 | Also with #1020 |
|---|---|---|
| Test files, tests | 231, 2,792 | 232, 2,805 |
| Failed, skipped, never collected | 0, 0, 0 | 0, 0, 0 |
| Routes that succeed in a test | 219 of 229 | 225 of 229 |
| Routes only refused or failing | 6 | 4 |
| Routes never requested | 4 | 0 |

The four that never succeed: `GET` and `DELETE /api/mcp` answer 405 on purpose.
`POST /api/animate` and `POST /api/iterate` ask for a generation, and no test
makes one succeed.

The route list comes from the running app. A separate scan of the source found
180 routes written out as text, and all are in the list. The other 49 are
registered from constants or lists, which the scan does not read.

| Source, at `a182cc46` with #1003 and #971 | Files loaded | Functions | Statement lines |
|---|---|---|---|
| `worker` and `shared` | 331/343 | 5,090/5,512 (92.3%) | 17,935/19,438 (92.3%) |
| of which `worker` | all but 3 | 2,150/2,325 (92.5%) | 8,954/9,428 (95.0%) |

In sign-in, sessions, bearer tokens, review links, media access and the storage
limit, every function runs. The exception is `requireTier` in
`middleware/auth.ts`, which nothing uses. In billing, five functions with a name
or a callback never run in `billing-checkout.ts` and `stripe.ts`, among them
`getSubscription` and `getCheckoutSession`.

## What the tests would notice

One comparison or value is changed at a time in a guard, and its tests run again.

| Guard | Changes | Noticed | Left |
|---|---|---|---|
| `services/storage-limit.ts` | 5 | 5 | none |
| `lib/scene-media-access.ts` | 8 | 8 (7 before #1020) | none |
| `middleware/auth.ts` | 8 | 7 with #1020 | `requireTier`, unused |
| `middleware/admin.ts` | 9 | 8 | the other-site check. The general sign-in check refuses the same request first |
| `auth/oauth.ts` | 7 | 6 | changes nothing observable |
| `services/stripe.ts` | 10 | 6 | two change nothing observable; one moves the 300-second limit by its exact last second; one makes an imported key exportable |

None of the changes left opens access. They were sorted by hand by the session
that ran them, so an independent look is still due.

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

- Running a line is not checking it. The changes above test six files only.
- Counts can differ slightly between runs, so no exact threshold is set.
- Providers are stubs. Nothing here shows a live Stripe, Google or X sign-in.
- After #1003, #971 and #1020 are on `main`, one run there should confirm the
  numbers before #606 is closed.

## Rollback

Delete this page. Nothing reads it.
