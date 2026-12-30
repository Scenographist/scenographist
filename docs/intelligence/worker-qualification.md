# Worker test qualification, 26 December 2026 (SCENO-INT-26, #606)

What the Worker tests run and what they would notice, on `main` at `a8565e9a`.
These are local runs, not CI steps, and no CI threshold depends on them. Both ran
in a clean checkout of that commit, with packages installed from its lockfile.

## What ran

| | `a182cc46` with #1003 and #971 | `main` at `a8565e9a` |
|---|---|---|
| Test files, tests | 231, 2,792 | 234, 2,863 |
| Failed, skipped, never collected | 0, 0, 0 | 0, 0, 0 |
| Routes that succeed in a test | 219 of 229 | 227 of 230 |
| Routes only refused or failing | 6 | 3 |
| Routes never requested | 4 | 0 |

The three that never succeed refuse on purpose: `GET` and `DELETE /api/mcp`
answer 405, and `POST /api/animate` has no video provider. 13 routes succeed only
in `access-matrix.test.ts`, which checks who may call them and not what they do.

The route list comes from the running app, so routes registered from constants or
lists are in it too.

| Source, at `a8565e9a` | Files loaded | Functions | Statement lines |
|---|---|---|---|
| `worker` and `shared` | 334/346 | 5,161/5,577 (92.5%) | 18,214/19,649 (92.7%) |
| of which `worker` | all but 3 | 2,196/2,365 (92.9%) | 9,148/9,557 (95.7%) |

In sign-in, sessions, bearer tokens, review links, media access and the storage
limit, every function ran. The exception was `requireTier` in
`middleware/auth.ts`, which nothing used and #1273 removed. In billing, five functions with a name
or a callback never run in `billing-checkout.ts` and `stripe.ts`, among them
`getSubscription` and `getCheckoutSession`.

## Receipts

| Report | Schema | Digest in the report |
|---|---|---|
| Source coverage | `sceno.intelligence.source-coverage/v1` | `edafb48ab7142651ee106f6af1ff204e736bdd481ff4b2943e52d04a1bcef0f0` |
| Route execution | `scenographist.route-execution/v1` | `052010dccd551d5b2abe1878a8ae492dfff9c7134fc38d5433ca9245eba0005c` |

Both reports name `a8565e9aaa31046f095d631116b71b3c3578cb41`. The reports are not
in the repository. To make them again, in a clean checkout after `npm ci`:

```bash
node --import tsx scripts/intelligence/source-coverage.ts worker --commit $(git rev-parse HEAD) --out coverage.json $(git ls-files 'worker/**/*.test.ts')
node --import tsx scripts/intelligence/route-execution.ts --out routes.json
node --import tsx scripts/intelligence/route-execution.ts --verify routes.json --commit $(git rev-parse HEAD)
```

A new run has another digest, because counts can differ slightly between runs.
Compare the totals.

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
test for each, and at `a8565e9a` each change fails exactly one test:

| Guard removed | Now fails |
|---|---|
| A sign-in code is tied to its redirect address | "refuses a code presented with another of the client's redirect URIs" |
| A refresh token expires | "refuses an expired refresh token and issues nothing for it" |
| A checkout belongs to this customer | "replaces a completed checkout only once this customer's own subscription has ended" |
| The old subscription has ended | the same test |
| A webhook is not dated in the future | "rejects a valid signature with a timestamp in the future" |

**The seven left in the first table.** A second reviewer, who wrote none of this
code, made the changes to the last four files again on `a8565e9a`: 27 of 34 were
noticed, and the same seven were left. They agree that none of the seven opens
access.

## Bad reports

| Report | Result |
|---|---|
| A test file or test recorded twice | refused |
| No test file, or no route list | refused |
| A file with no test, or with every test skipped | partial, and the file is named |
| A tracked file that was not collected | partial, and the file is named |
| Altered totals or rows | refused |
| From another commit | a route report is refused by `--verify --commit` (#1020). A coverage report names its commit, but its tool has no `--verify`: compare the commit yourself |

## Limits

- Running a line is not checking it. The changes above cover a few guards only.
- Counts can differ slightly between runs, so no exact threshold is set.
- Providers are stubs. Nothing here shows a live Stripe, Google or X sign-in.

## Rollback

Delete this page. Nothing reads it.
